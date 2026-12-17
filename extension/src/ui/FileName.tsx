// A file name in the UI: Hebrew with digits and an English extension must read the same way in the card and the history.
//
// In a right-to-left name the extension sits at the far end with a small gap, so ".docx" is never glued to the last word. It is its own left-to-right unit that never shrinks, and the rest of the name is isolated, so a long name
// is cut in the middle of the name and never at ".docx". The direction of the whole name follows its first letter:
// "תרגיל_3.docx" runs right to left, "homework_3.docx" left to right.
//
// The text content stays exactly the name given (callers sanitize it first; see sanitizeDisplayName).
import type { ReactNode } from 'react';

const FIRST_LETTER_HEBREW = /^[^A-Za-z֐-׿]*[֐-׿]/;

/** "a.b.docx" -> ["a.b", ".docx"]; a name with no usable extension has an empty second part. */
export function splitExtension(name: string): [string, string] {
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || name.length - dot > 12 || /\s/.test(name.slice(dot))) return [name, ''];
  return [name.slice(0, dot), name.slice(dot)];
}

export function FileName({ name, className = '', testId }: { name: string; className?: string; testId?: string }): ReactNode {
  const [base, ext] = splitExtension(name);
  const rtl = FIRST_LETTER_HEBREW.test(name);
  return (
    <span
      dir={rtl ? 'rtl' : 'ltr'}
      title={name}
      {...(testId !== undefined && { 'data-testid': testId })}
      className={`flex min-w-0 items-baseline ${className}`}
    >
      <span dir="auto" className="min-w-0 truncate [unicode-bidi:isolate]">{base}</span>
      {ext !== '' && <span dir="ltr" className={`shrink-0 [unicode-bidi:isolate]${rtl ? ' me-1' : ''}`}>{ext}</span>}
    </span>
  );
}
