export const MAX_FILES = 5;
export const MAX_FILE_BYTES = 10 * 1024 * 1024;

const textExtensions = 'txt md csv tsv json jsonl yaml yml xml html htm log py ipynb r js jsx ts tsx css sql sh ps1 bat cmd toml ini cfg conf c cpp h hpp java go rs rb php tex diff patch'.split(' ');
export const imageTypes = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };
export const acceptedExtensions = [...textExtensions, ...Object.keys(imageTypes), 'pdf', 'docx', 'zip'];

export function fileExtension(name) {
  return name.includes('.') ? name.split('.').pop().toLowerCase() : '';
}

export function attachmentKind(name) {
  const extension = fileExtension(name);
  if (Object.hasOwn(imageTypes, extension)) return 'image';
  if (extension === 'pdf' || extension === 'zip' || extension === 'docx') return extension;
  if (textExtensions.includes(extension) || /^(readme|license|makefile|dockerfile)$/i.test(name)) return 'text';
  return null;
}
