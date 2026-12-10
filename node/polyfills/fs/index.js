import path from '../path.js';

function error(code, syscall, file) {
  return Object.assign(new Error(`${code}: ${syscall} '${file}'`), { code, syscall, path: file });
}

const absolute = file => path.resolve('/home', file);
const utf8 = new TextDecoder();

export class InMemoryFS {
  constructor() {
    this.files = Object.create(null);
    this.directories = new Set(['/', '/home']);
    for (const name of Object.getOwnPropertyNames(InMemoryFS.prototype)) {
      if (name === 'constructor') continue;
      this[name] = this[name].bind(this);
      if (!name.endsWith('Sync') || name === 'existsSync') continue;
      this[name.slice(0, -4)] = (...args) => {
        const callback = typeof args.at(-1) === 'function' && args.pop();
        let result;
        try {
          result = this[name](...args);
        } catch (err) {
          if (!callback) throw err;
          return callback(err);
        }
        if (callback) callback(null, result);
      };
    }
  }

  mkdirSync(file, options) {
    const dir = absolute(file);
    if (this.existsSync(dir)) {
      if (options?.recursive && this.directories.has(dir)) return;
      throw error('EEXIST', 'mkdir', dir);
    }
    const parent = path.dirname(dir);
    let first;
    if (!this.directories.has(parent)) {
      if (Object.hasOwn(this.files, parent)) throw error('ENOTDIR', 'mkdir', parent);
      if (!options?.recursive) throw error('ENOENT', 'mkdir', dir);
      first = this.mkdirSync(parent, options);
    }
    this.directories.add(dir);
    if (options?.recursive) return first ?? dir;
  }

  writeFileSync(file, content) {
    const name = absolute(file);
    if (this.directories.has(name)) throw error('EISDIR', 'open', name);
    // Existing virtual modules can be registered before their parent directories.
    const parent = path.dirname(name);
    if (!this.directories.has(parent)) this.mkdirSync(parent, { recursive: true });
    this.files[name] = content;
  }

  readFileSync(file, options) {
    const name = absolute(file);
    if (this.directories.has(name)) throw error('EISDIR', 'open', name);
    if (!Object.hasOwn(this.files, name)) throw error('ENOENT', 'open', name);
    const content = this.files[name];
    const encoding = typeof options === 'string' ? options : options?.encoding;
    if (encoding && ArrayBuffer.isView(content)) {
      const decoder = encoding === 'utf8' || encoding === 'utf-8' ? utf8 : new TextDecoder(encoding);
      return decoder.decode(content);
    }
    return content;
  }

  existsSync(file) {
    const name = absolute(file);
    return this.directories.has(name) || Object.hasOwn(this.files, name);
  }

  accessSync(file) {
    if (!this.existsSync(file)) throw error('ENOENT', 'access', file);
  }

  realpathSync(file) {
    this.accessSync(file);
    return absolute(file);
  }

  statSync(file, options) {
    const name = absolute(file);
    if (!this.existsSync(name)) {
      if (options?.throwIfNoEntry === false) return;
      throw error('ENOENT', 'stat', name);
    }
    const directory = this.directories.has(name);
    const content = this.files[name];
    return {
      size: typeof content === 'string' ? new TextEncoder().encode(content).length : content?.byteLength ?? 0,
      isFile: () => !directory,
      isDirectory: () => directory,
      isSymbolicLink: () => false,
    };
  }

  lstatSync(file, options) {
    return this.statSync(file, options);
  }

  renameSync(from, to) {
    const source = absolute(from);
    const target = absolute(to);
    const directory = this.statSync(source).isDirectory();
    if (source === target) return;
    if (source === '/' || target.startsWith(source + '/')) throw error('EINVAL', 'rename', source);
    if (!this.statSync(path.dirname(target)).isDirectory()) throw error('ENOTDIR', 'rename', target);
    if (this.existsSync(target)) {
      if (directory !== this.directories.has(target)) {
        throw error(directory ? 'ENOTDIR' : 'EISDIR', 'rename', target);
      }
      if (directory && this.readdirSync(target).length) throw error('ENOTEMPTY', 'rename', target);
    }

    const within = name => name === source || name.startsWith(source + '/');
    for (const dir of [...this.directories].filter(within)) {
      this.directories.delete(dir);
      this.directories.add(target + dir.slice(source.length));
    }
    for (const name of Object.keys(this.files).filter(within)) {
      this.files[target + name.slice(source.length)] = this.files[name];
      delete this.files[name];
    }
  }

  rmSync(file, options) {
    const name = absolute(file);
    if (!this.existsSync(name) && options?.force) return;
    if (!this.directories.has(name)) return this.unlinkSync(name);
    if (!options?.recursive || name === '/') throw error('EISDIR', 'rm', name);
    for (const child of this.readdirSync(name)) this.rmSync(path.join(name, child), options);
    this.directories.delete(name);
  }

  unlinkSync(file) {
    const name = absolute(file);
    if (this.directories.has(name)) throw error('EISDIR', 'unlink', name);
    if (!Object.hasOwn(this.files, name)) throw error('ENOENT', 'unlink', name);
    delete this.files[name];
  }

  readdirSync(file, options) {
    const dir = absolute(file);
    if (!this.statSync(dir).isDirectory()) throw error('ENOTDIR', 'scandir', dir);
    return [...this.directories, ...Object.keys(this.files)]
      .filter(name => name !== dir && path.dirname(name) === dir)
      .sort()
      .map(name => options?.withFileTypes
        ? { name: path.basename(name), parentPath: dir, ...this.statSync(name) }
        : path.basename(name));
  }
}

globalThis.fs ??= new InMemoryFS();
const fs = globalThis.fs;
export default fs;
export { fs as 'module.exports' };
