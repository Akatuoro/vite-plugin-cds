class Path {
  static posix = Path
  static delimiter = ':'
  static win32 = {
    sep: '\\',
    parse(file) {
      const root = file.match(/^(?:[a-z]:[\\/]?|[\\/]{2}[^\\/]+[\\/][^\\/]+[\\/]?|[\\/])/i)?.[0] ?? '';
      const rest = file.slice(root.length).replace(/[\\/]+$/, '');
      const index = Math.max(rest.lastIndexOf('/'), rest.lastIndexOf('\\'));
      const base = rest.slice(index + 1);
      const ext = Path.extname(base);
      return { root, dir: root + rest.slice(0, Math.max(0, index)), base, ext, name: base.slice(0, base.length - ext.length) };
    },
    isAbsolute: file => /^(?:[a-z]:)?[\\/]/i.test(file),
  }

  static isAbsolute(file) {
    return file.startsWith('/');
  }

  static sep = '/'
  static cwd = '/'

  // Join multiple path segments into one
  static join(...segments) {
    return Path.normalize(segments.filter(Boolean).join('/'));
  }

  // Get the directory name of a path
  static dirname(path) {
    const parts = path.split('/').filter(Boolean);
    parts.pop(); // Remove the last part (file or directory)
    return '/' + parts.join('/');
  }

  // Get the base name of a path
  static basename(path, ext) {
    const base = path.split('/').filter(Boolean).pop() || '';
    if (ext && base.endsWith(ext)) {
      return base.slice(0, -ext.length);
    }
    return base;
  }

  // Get the file extension of a path
  static extname(path) {
    const base = Path.basename(path);
    const dotIndex = base.lastIndexOf('.');
    return dotIndex > 0 ? base.slice(dotIndex) : '';
  }

  // Resolve a sequence of paths into an absolute path
  static resolve(...segments) {
    let resolvedPath = Path.cwd.split('/').filter(Boolean);
    for (const segment of segments) {
      if (segment.startsWith('/')) {
        resolvedPath = []; // Reset if an absolute path is encountered
      }
      segment.split('/').forEach(part => {
        if (part === '..') {
          resolvedPath.pop(); // Go up one level
        } else if (part !== '.' && part !== '') {
          resolvedPath.push(part); // Add valid parts
        }
      });
    }
    return '/' + resolvedPath.join('/');
  }

  // Normalize a path (remove redundant slashes and resolve `.` and `..`)
  static normalize(path) {
    const absolute = path.startsWith('/');
    const parts = [];
    for (const part of path.split('/')) {
      if (!part || part === '.') continue;
      if (part === '..') {
        if (parts.length && parts.at(-1) !== '..') parts.pop();
        else if (!absolute) parts.push(part);
      } else {
        parts.push(part);
      }
    }
    const result = (absolute ? '/' : '') + parts.join('/') || '.';
    return result !== '/' && path.endsWith('/') ? result + '/' : result;
  }

  // Get the relative path from one path to another
  static relative(from, to) {
    const fromPath = Path.resolve(from);
    const toPath = Path.resolve(to);

    if (fromPath === toPath) {
      return '';
    }

    const fromParts = fromPath.split('/').filter(Boolean);
    const toParts = toPath.split('/').filter(Boolean);
    const maxLength = Math.min(fromParts.length, toParts.length);
    let commonIndex = 0;

    while (commonIndex < maxLength && fromParts[commonIndex] === toParts[commonIndex]) {
      commonIndex += 1;
    }

    const upLevels = fromParts.length - commonIndex;
    const relativeParts = [];

    for (let i = 0; i < upLevels; i += 1) {
      relativeParts.push('..');
    }

    relativeParts.push(...toParts.slice(commonIndex));

    return relativeParts.join('/');
  }

  // Parse a path into { root, dir, base, ext, name }
  static parse(path) {
    const root = path.startsWith('/') ? '/' : '';
    const parts = path.split('/').filter(Boolean);
    const base = parts.pop() || '';
    const dir = root + parts.join('/');
    const ext = Path.extname(base);
    const name = ext ? base.slice(0, -ext.length) : base;

    return { root, dir, base, ext, name };
  }

}

export default Path;

export { Path as 'module.exports' };
