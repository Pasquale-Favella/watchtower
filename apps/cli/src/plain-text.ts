/** Agents send control sequences in file names and tool titles; a terminal would obey them. */
// eslint-disable-next-line no-control-regex -- the control characters are what it removes
export const plainText = (text: string): string => text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '')
