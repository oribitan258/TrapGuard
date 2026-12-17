// DOCX scan entry. Port of workers/docx_worker.py `_scan`.
//
// Step 5: reads every story of the package (body, tables, text boxes, headers,
// footers, footnotes, endnotes; model.ts), judges each run against what is
// behind it (color.ts, styles.ts), and joins concealed runs before classifying
// (conceal.ts). Parts are found through the document's relationships (parts.ts).
//
// The main document decides whether the scan can run: it failing to open is
// CORRUPT (OVERSIZED for a declared decompression bomb), as before. Any other
// part that cannot be read or parsed is skipped, so a junk part cannot turn a
// trap in the body into a "scan not completed". A throw while judging is
// INTERNAL (fail-open at the gate), never an uncaught exception.
import { loadPackage, DecompressionLimitError, type Package } from '../zip';
import {
  corruptReport,
  internalErrorReport,
  encryptedReport,
  oversizedReport,
  isEncryptedOoxml,
} from '../report';
import type { XmlNode } from '../xml';
import { firstChild } from '../xml';
import { backdrops, pageColor, partRoot, readDocx, shownBranches, type PartInput } from './model';
import { parseTheme } from './color';
import { parseStyles } from './styles';
import { docxParts, ROOT_TAG } from './parts';
import { docxHidden, scanConcealed } from './conceal';
import { withHiddenFrom } from '../../review';
import type { OnFound } from '../../progress';
import type { FileInfo, Report } from '../../schema';

/** An optional part's root element, or undefined when it is absent or cannot be read. */
async function optionalRoot(pkg: Package, name: string | undefined, tag: string): Promise<XmlNode | undefined> {
  if (name === undefined) return undefined;
  try {
    return partRoot(await pkg.text(name), tag);
  } catch {
    return undefined;
  }
}

export async function scanDocx(file: File, fileInfo: FileInfo, onFound?: OnFound): Promise<Report> {
  let pkg: Package;
  let documentXml: string | null;
  try {
    const data = new Uint8Array(await file.arrayBuffer());
    // A password-encrypted DOCX is an OLE2/CFB container, not a ZIP — report it
    // accurately as ENCRYPTED instead of letting JSZip reject it as CORRUPT.
    if (isEncryptedOoxml(data)) return encryptedReport(fileInfo);
    pkg = await loadPackage(data);
    documentXml = await pkg.text('word/document.xml');
  } catch (err) {
    // A declared decompression bomb → OVERSIZED (fail open), not CORRUPT.
    if (err instanceof DecompressionLimitError) return oversizedReport(fileInfo);
    return corruptReport(fileInfo);
  }
  if (documentXml === null) return corruptReport(fileInfo);

  try {
    const docRoot = partRoot(documentXml, 'w:document');
    let relsXml: string | null = null;
    try {
      relsXml = await pkg.text('word/_rels/document.xml.rels');
    } catch {
      relsXml = null;
    }
    const found = docxParts(relsXml, pkg.names());
    const settings = await optionalRoot(pkg, found.settings[0], 'w:settings');
    const theme = parseTheme(
      await optionalRoot(pkg, found.theme[0], 'a:theme'),
      settings !== undefined ? firstChild(settings, 'w:clrSchemeMapping') : undefined,
    );
    const styles = parseStyles(await optionalRoot(pkg, found.styles[0], 'w:styles'), theme);
    const page = pageColor(docRoot, settings, theme);
    const parts: PartInput[] = [{ part: null, root: docRoot }];
    for (const kind of ['header', 'footer', 'footnotes', 'endnotes'] as const) {
      const names = found[kind];
      for (let i = 0; i < names.length; i++) {
        const part = kind === 'header' || kind === 'footer' ? `${kind}${i + 1}` : kind;
        parts.push({ part, root: await optionalRoot(pkg, names[i], ROOT_TAG[kind]) });
      }
    }
    const paragraphs = readDocx(parts, theme, page, styles);
    const allThreats = scanConcealed(paragraphs);
    onFound?.({ threats: allThreats, hidden: [] });

    const report: Report = {
      ok: true,
      file: fileInfo,
      verdict: allThreats.length > 0 ? 'infected' : 'clean',
      threats: allThreats,
      sanitized: false,
      error: null,
    };
    return withHiddenFrom(report, () => docxHidden(paragraphs, backdrops(parts, theme), shownBranches(parts))) ?? internalErrorReport(fileInfo);
  } catch {
    return internalErrorReport(fileInfo);
  }
}
