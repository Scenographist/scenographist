/** Text that a spreadsheet would run as a formula, made plain with a leading apostrophe. All other text is unchanged. */
export const csvGuard = (text: string) => (/^\s*[=+@-]/.test(text) ? `'${text}` : text);
