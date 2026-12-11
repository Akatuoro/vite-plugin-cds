import path from '../path.js';

function error(code, syscall, file) {
  return Object.assign(new Error(`${code}: ${syscall} '${file}'`), { code, syscall, path: file });
}

let utf8;

export class InMemoryFS {
  constructor() {
    this.cwd = '/home';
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

  #absolute(file) {
    return path.resolve(this.cwd, file);
  }

  mkdirSync(file, options) {
    const dir = this.#absolute(file);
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
    const name = this.#absolute(file);
    if (this.directories.has(name)) throw error('EISDIR', 'open', name);
    // Existing virtual modules can be registered before their parent directories.
    const parent = path.dirname(name);
    if (!this.directories.has(parent)) this.mkdirSync(parent, { recursive: true });
    this.files[name] = content;
  }

  appendFileSync(file, content) {
    const name = this.#absolute(file);
    if (!this.existsSync(name)) return this.writeFileSync(name, content);
    const existing = this.readFileSync(name);
    if (typeof existing === 'string' && typeof content === 'string') {
      return this.writeFileSync(name, existing + content);
    }

    const encoder = new TextEncoder();
    const bytes = value => typeof value === 'string'
      ? encoder.encode(value)
      : new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    const before = bytes(existing);
    const after = bytes(content);
    const combined = new Uint8Array(before.length + after.length);
    combined.set(before);
    combined.set(after, before.length);
    this.writeFileSync(name, combined);
  }

  readFileSync(file, options) {
    const name = this.#absolute(file);
    if (this.directories.has(name)) throw error('EISDIR', 'open', name);
    if (!Object.hasOwn(this.files, name)) throw error('ENOENT', 'open', name);
    const content = this.files[name];
    const encoding = typeof options === 'string' ? options : options?.encoding;
    if (encoding && ArrayBuffer.isView(content)) {
      const decoder = encoding === 'utf8' || encoding === 'utf-8'
        ? (utf8 ??= new TextDecoder())
        : new TextDecoder(encoding);
      return decoder.decode(content);
    }
    return content;
  }

  existsSync(file) {
    const name = this.#absolute(file);
    return this.directories.has(name) || Object.hasOwn(this.files, name);
  }

  accessSync(file) {
    if (!this.existsSync(file)) throw error('ENOENT', 'access', file);
  }

  realpathSync(file) {
    this.accessSync(file);
    return this.#absolute(file);
  }

  cpSync(from, to, { recursive = false, force = true, errorOnExist = false } = {}) {
    const source = this.#absolute(from);
    const target = this.#absolute(to);
    const directory = this.statSync(source).isDirectory();
    if (source === target || (directory && target.startsWith(source === '/' ? '/' : source + '/'))) {
      throw error('EINVAL', 'cp', target);
    }

    if (directory) {
      if (!recursive) throw error('EISDIR', 'cp', source);
      this.mkdirSync(target, { recursive: true });
      for (const name of this.readdirSync(source)) {
        this.cpSync(path.join(source, name), path.join(target, name), { recursive, force, errorOnExist });
      }
    } else {
      if (this.existsSync(target) && !force) {
        if (errorOnExist) throw error('EEXIST', 'cp', target);
        return;
      }
      const contents = this.readFileSync(source);
      this.writeFileSync(target, typeof contents === 'string' ? contents : contents.slice());
    }
  }

  statSync(file, options) {
    const name = this.#absolute(file);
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
    const source = this.#absolute(from);
    const target = this.#absolute(to);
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
    const name = this.#absolute(file);
    if (!this.existsSync(name) && options?.force) return;
    if (!this.directories.has(name)) return this.unlinkSync(name);
    if (!options?.recursive || name === '/') throw error('EISDIR', 'rm', name);
    for (const child of this.readdirSync(name)) this.rmSync(path.join(name, child), options);
    this.directories.delete(name);
  }

  unlinkSync(file) {
    const name = this.#absolute(file);
    if (this.directories.has(name)) throw error('EISDIR', 'unlink', name);
    if (!Object.hasOwn(this.files, name)) throw error('ENOENT', 'unlink', name);
    delete this.files[name];
  }

  readdirSync(file, options) {
    const dir = this.#absolute(file);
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
