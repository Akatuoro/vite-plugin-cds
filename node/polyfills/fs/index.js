import path from '../path.js';
import { Buffer } from '../buffer.js';
import { Readable } from '../stream.js';

function error(code, syscall, file) {
  return Object.assign(new Error(`${code}: ${syscall} '${file}'`), { code, syscall, path: file });
}

let utf8, encoder;
const encode = value => (encoder ??= new TextEncoder()).encode(value);
const constants = { F_OK: 0, R_OK: 4, W_OK: 2, X_OK: 1 };

export function stats(value) {
  if (value.ctimeMs !== undefined) value.ctime = new Date(value.ctimeMs);
  if (value.mtimeMs !== undefined) value.mtime = new Date(value.mtimeMs);
  const type = value.mode & 0o170000;
  value.isFile = () => type === 0o100000;
  value.isDirectory = () => type === 0o040000;
  value.isSymbolicLink = () => type === 0o120000;
  return value;
}

// Directory entries own their children. Moving a tree changes only its parent entry.
let nextIno = 1;
class Node {
  constructor(parent, name, mode, data) {
    this.parent = parent;
    this.name = name;
    this.mode = mode;
    this.ino = nextIno++;
    this.ctimeMs = this.mtimeMs = Date.now();
    this.data = data;
    if ((mode & 0o170000) === 0o040000) this.children = new Map();
    parent?.children.set(name, this);
  }

  get path() {
    if (!this.parent) return '/';
    return this.parent.parent ? this.parent.path + '/' + this.name : '/' + this.name;
  }

  get link() { return (this.mode & 0o170000) === 0o120000; }

  stat() {
    const { mode, ino, mtimeMs, ctimeMs, data } = this;
    const size = typeof data === 'string' ? encode(data).length : data?.byteLength ?? data?.size ?? 0;
    return stats({ mode, ino, mtimeMs, ctimeMs, size });
  }
}

// A lookup can also identify an empty slot for creation or rename.
class Entry {
  constructor(parent, key, node, first) {
    this.parent = parent;
    this.key = key;
    this.node = node;
    this.first = first;
  }

  mkdirSync(options) {
    const { node, parent, key, first } = this;
    if (node) {
      if (options?.recursive && node.children) return;
      throw error('EEXIST', 'mkdir', node.path);
    }
    const dir = new Node(parent, key, 0o040755);
    if (options?.recursive) return first ?? dir.path;
  }

  writeFileSync(content, options) {
    const { node, parent, key } = this;
    if (node && options?.flag === 'wx') throw error('EEXIST', 'open', node.path);
    if (node?.children) throw error('EISDIR', 'open', node.path);
    if (!node) new Node(parent, key, 0o100000 | ((options?.mode ?? 0o644) & 0o7777), content);
    else {
      node.data = content;
      node.mtimeMs = Date.now();
    }
  }

  appendFileSync(content, options) {
    const existing = this.node?.data;
    if (existing === undefined || this.node.children) return this.writeFileSync(content, options);
    if (!content.length) return;
    if (typeof existing === 'string' && typeof content === 'string') content = existing + content;
    else {
      const bytes = value => typeof value === 'string' ? encode(value) : new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
      const before = bytes(existing), after = bytes(content);
      const combined = new Uint8Array(before.length + after.length);
      combined.set(before);
      combined.set(after, before.length);
      content = combined;
    }
    this.writeFileSync(content, options);
  }

  readFileSync(options) {
    const { node } = this;
    if (node.children) throw error('EISDIR', 'open', node.path);
    const content = typeof FileReaderSync !== 'undefined' && node.data instanceof Blob ? new FileReaderSync().readAsText(node.data) : node.data;
    const encoding = typeof options === 'string' ? options : options?.encoding;
    if (!ArrayBuffer.isView(content)) return content;
    if (!encoding) return content.slice();
    const decoder = encoding === 'utf8' || encoding === 'utf-8' ? (utf8 ??= new TextDecoder()) : new TextDecoder(encoding);
    return decoder.decode(content);
  }

  existsSync() { return Boolean(this.node); }
  realpathSync() { return this.node.path; }
  statSync() { return this.node.stat(); }
  lstatSync() { return this.node.stat(); }

  accessSync(mode = constants.F_OK) {
    const { node } = this;
    if ((mode & constants.R_OK && !(node.mode & 0o444)) ||
        (mode & constants.W_OK && !(node.mode & 0o222)) ||
        (mode & constants.X_OK && !(node.mode & 0o111))) throw error('EACCES', 'access', node.path);
  }

  symlinkSync(target) {
    const { node, parent, key } = this;
    if (!target) throw error('ENOENT', 'symlink', key);
    if (node) throw error('EEXIST', 'symlink', node.path);
    new Node(parent, key, 0o120777, target);
  }

  readlinkSync(options) {
    const { node } = this;
    if (!node.link) throw error('EINVAL', 'readlink', node.path);
    return (typeof options === 'string' ? options : options?.encoding) === 'buffer' ? encode(node.data) : node.data;
  }

  chmodSync(mode) { this.node.mode = (this.node.mode & 0o170000) | (mode & 0o7777); }
  utimesSync(atime, mtime) { this.node.mtimeMs = mtime instanceof Date ? mtime.getTime() : Number(mtime) * 1000; }

  renameSync(target) {
    const { node, parent, key } = this;
    if (node === target.node) return;
    if (!parent || !target.parent) throw error('EBUSY', 'rename', node.path);
    for (let dir = target.parent; dir; dir = dir.parent) {
      if (dir === node) throw error('EINVAL', 'rename', node.path);
    }
    if (target.node) {
      if (!!node.children !== !!target.node.children) throw error(node.children ? 'ENOTDIR' : 'EISDIR', 'rename', target.node.path);
      if (target.node.children?.size) throw error('ENOTEMPTY', 'rename', target.node.path);
    }
    parent.children.delete(key);
    node.parent = target.parent;
    node.name = target.key;
    node.parent.children.set(node.name, node);
  }

  rmSync(options) {
    const { node, parent, key } = this;
    if (!parent || (node.children && !options?.recursive)) throw error('EISDIR', 'rm', node.path);
    parent.children.delete(key);
  }

  rmdirSync() {
    const { node, parent, key } = this;
    if (!node.children) throw error('ENOTDIR', 'rmdir', node.path);
    if (!parent) throw error('EBUSY', 'rmdir', node.path);
    if (node.children.size) throw error('ENOTEMPTY', 'rmdir', node.path);
    parent.children.delete(key);
  }

  unlinkSync() {
    const { node, parent, key } = this;
    if (node.children) throw error('EISDIR', 'unlink', node.path);
    parent.children.delete(key);
  }

  readdirSync(options) {
    const { node } = this;
    if (!node.children) throw error('ENOTDIR', 'scandir', node.path);
    const names = [...node.children.keys()].sort();
    if (!options?.withFileTypes) return names;
    const parentPath = node.path;
    return names.map(name => stats({ name, parentPath, mode: node.children.get(name).mode }));
  }
}

export const cacheable = new Set(['readFileSync', 'statSync', 'lstatSync', 'existsSync', 'realpathSync', 'readlinkSync']);
const reads = new Set([...cacheable, 'accessSync', 'readdirSync']);
const operations = Object.getOwnPropertyNames(Entry.prototype).filter(name => name.endsWith('Sync'));
const acceptsMissing = new Set(['writeFileSync', 'appendFileSync', 'mkdirSync', 'symlinkSync', 'existsSync']);
const noFollow = new Set(['lstatSync', 'readlinkSync', 'symlinkSync', 'unlinkSync', 'rmSync', 'rmdirSync', 'renameSync', 'mkdirSync']);

export class InMemoryFS {
  #descriptors = new Map();
  #nextDescriptor = 3;
  #root = new Node(null, '', 0o040755);
  #revision = 0;
  #volumes = new Set();

  get revision() {
    let value = this.#revision;
    for (const volume of this.#volumes) value += volume.revision;
    return value;
  }

  // A local mount protects a file or directory. Remote volumes require a directory.
  mount(dir, volume) {
    dir = path.resolve(this.cwd, dir);
    if (dir === '/' || volume === this) throw error('EBUSY', 'mount', dir);
    const { node, mount } = this.#lookup(dir, 'mount');
    if (mount || node?.mounted || node?.link) throw error('EBUSY', 'mount', dir);
    if ((volume && !node.children) || node.path !== dir) throw error('ENOTDIR', 'mount', dir);
    node.mount = { dir, volume };
    for (let current = node; current; current = current.parent) current.mounted = true;
    if (volume) this.#volumes.add(volume);
    this.#changed();
  }

  constructor() {
    this.cwd = '/home';
    new Node(this.#root, 'home', 0o040755);
    this.constants = constants;
    for (const name of [...operations, ...Object.getOwnPropertyNames(InMemoryFS.prototype)]) {
      if (name === 'constructor' || name === 'revision') continue;
      this[name] = operations.includes(name) ? (...args) => this.invoke(null, name, args) : this[name].bind(this);
      if (!name.endsWith('Sync') || name === 'existsSync') continue;
      this[name.slice(0, -4)] = (...args) => {
        const callback = typeof args.at(-1) === 'function' && args.pop();
        let result;
        try {
          result = this[name](...args);
        } catch (err) {
          if (!callback) throw err;
          return queueMicrotask(() => callback(err));
        }
        if (callback) queueMicrotask(() => {
          if (name === 'readSync' || name === 'writeSync' || name === 'writevSync') callback(null, result, args[1]);
          else callback(null, result);
        });
      };
    }
    this.realpathSync.native = this.realpathSync;
    this.realpath.native = this.realpath;
  }

  #changed(file, target, event, resolved) {
    this.#revision++;
    this.onChange?.(this.revision, file, target, event, resolved);
  }

  // Walk once, stopping at a mount so its owner resolves the remaining links.
  #lookup(file, op, root, options) {
    if (!file) throw error('ENOENT', op, file);
    const absolute = path.isAbsolute(file) ? file : this.cwd + '/' + file;
    const recursive = op === 'mkdirSync' && options?.recursive;
    const createParents = recursive || op === 'mount' || op === 'writeFileSync' || op === 'appendFileSync';
    const parts = absolute.split('/').filter(Boolean);
    if (absolute.endsWith('/')) parts.push('.');
    let node = this.#root, first, links = 0;
    while (parts.length) {
      const key = parts.shift();
      if (!node.children) throw error('ENOTDIR', op, absolute);
      if (key === '.') continue;
      if (key === '..') {
        if (root && node.path === root) throw { path: file, redirect: [path.dirname(root), ...parts].join('/') };
        node = node.parent ?? node;
        continue;
      }
      const parent = node;
      node = parent.children.get(key);
      if (!node) {
        if (!parts.length && op !== 'mount') return new Entry(parent, key, null, first);
        if (!createParents) throw error('ENOENT', op, absolute);
        node = new Node(parent, key, 0o040755);
        first ??= node.path;
      }
      if (node.mount) {
        if (node.mount.volume || op === 'mount') return { mount: node.mount, path: [node.mount.dir, ...parts].join('/') };
        if (!reads.has(op)) throw error('EROFS', op, absolute);
      }
      if (node.link && (parts.length || recursive || !noFollow.has(op))) {
        if (++links > 40) throw error('ELOOP', op, absolute);
        const target = node.data;
        if (path.isAbsolute(target) && root && target !== root && !target.startsWith(root + '/')) {
          throw { path: file, redirect: [target, ...parts].join('/') };
        }
        node = path.isAbsolute(target) ? this.#root : parent;
        if (target.endsWith('/')) parts.unshift('.');
        parts.unshift(...target.split('/').filter(Boolean));
      }
    }
    return new Entry(node.parent, node.name, node, first);
  }

  invoke(root, name, args, links = 0) {
    if (!operations.includes(name)) throw error('EINVAL', 'invoke', name);
    const index = name === 'symlinkSync' ? 1 : 0;
    const file = args[index], options = args[1];
    const optional = (name === 'rmSync' && options?.force) ||
      ((name === 'statSync' || name === 'lstatSync') && options?.throwIfNoEntry === false);
    try {
      const entry = this.#lookup(file, name, root, options);
      const target = name === 'renameSync' && this.#lookup(args[1], name, root);
      if (target && entry.mount !== target.mount) throw error('EXDEV', 'rename', file);
      if (entry.mount) {
        args[index] = entry.path;
        if (target) args[1] = target.path;
        const { volume, dir } = entry.mount;
        return volume.invoke(dir, name, args);
      }
      if (!entry.node && !acceptsMissing.has(name)) {
        if (optional) return;
        throw error('ENOENT', name, path.resolve(this.cwd, file));
      }
      if (name === 'rmSync' || name === 'rmdirSync' || target) {
        for (const node of [entry.node, target?.node]) {
          if (!node?.children) continue;
          if (node.path === root || node.mounted) throw error('EBUSY', name, node.path);
        }
      }
      // A symlink's first argument is its literal target. Rename takes two resolved entries.
      const params = target ? [target] : index ? [args[0]] : args.slice(1);
      const result = entry[name](...params);
      if (!reads.has(name)) {
        if (entry.node) entry.node.ctimeMs = Date.now();
        const to = target ? path.resolve(this.cwd, args[1]) : undefined;
        const rename = !entry.node || target || ['unlinkSync', 'rmSync', 'rmdirSync'].includes(name);
        // Watchers use the requested path. Content snapshots need the actual file behind links.
        this.#changed(path.resolve(this.cwd, file), to, rename ? 'rename' : 'change', rename ? undefined : entry.node.path);
      }
      return result;
    } catch (err) {
      if (err.redirect && !root && links < 40) {
        args[name === 'renameSync' && err.path === args[1] ? 1 : index] = err.redirect;
        return this.invoke(root, name, args, links + 1);
      }
      if (root && err.redirect) throw err;
      if (name === 'existsSync') return false;
      if (optional && err.code === 'ENOENT') return;
      throw err.redirect ? error('ELOOP', name, file) : err;
    }
  }

  createReadStream(file, options = {}) {
    const { start = 0, end = Infinity } = options;
    const stream = new Readable();
    const encoding = typeof options === 'string' ? options : options.encoding;
    if (encoding) stream.setEncoding(encoding);
    // Virtual files are already in memory. Slice bytes before decoding ranges.
    this.readFile(file, (err, contents) => {
      if (stream.destroyed) return;
      if (err) return stream.destroy(err);
      const data = Buffer.from(contents).subarray(start, end + 1);
      if (data.length) stream.push(data);
      stream.push(null);
    });
    return stream;
  }

  openSync(file, flags, mode) {
    if (flags === 'w' || flags === 'wx') {
      this.writeFileSync(file, '', { mode, flag: flags });
      flags = 'w';
    } else if (flags === 'a') {
      this.appendFileSync(file, '', { mode });
    } else if (flags !== 'r') throw error('EINVAL', 'open', file);
    const name = this.realpathSync(file);
    const fd = this.#nextDescriptor++;
    this.#descriptors.set(fd, { name, flags, position: 0 });
    return fd;
  }

  #descriptor(fd, syscall, flags) {
    const descriptor = this.#descriptors.get(fd);
    if (!descriptor || (flags && flags !== descriptor.flags)) throw error('EBADF', syscall, fd);
    return descriptor;
  }

  readSync(fd, buffer, offset, length, position) {
    const descriptor = this.#descriptor(fd, 'read', 'r');
    const data = this.readFileSync(descriptor.name);
    const bytes = typeof data === 'string' ? encode(data) : data;
    const start = position ?? descriptor.position;
    const chunk = bytes.subarray(start, start + length);
    buffer.set(chunk, offset);
    if (position == null) descriptor.position += chunk.length;
    return chunk.length;
  }

  writeSync(fd, data, offset, length, position) {
    const descriptor = this.#descriptor(fd, 'write');
    if (descriptor.flags === 'r') throw error('EBADF', 'write', fd);
    const string = typeof data === 'string';
    const bytes = string ? encode(data) : data.subarray(offset ?? 0, (offset ?? 0) + (length ?? data.length));
    if (descriptor.flags === 'a') {
      this.appendFileSync(descriptor.name, bytes);
      return bytes.length;
    }
    const explicitPosition = string ? offset : position;
    const start = explicitPosition ?? descriptor.position;
    const existing = this.readFileSync(descriptor.name);
    const previous = typeof existing === 'string' ? encode(existing) : existing;
    const next = new Uint8Array(Math.max(previous.length, start + bytes.length));
    next.set(previous);
    next.set(bytes, start);
    this.writeFileSync(descriptor.name, next);
    if (explicitPosition == null) descriptor.position += bytes.length;
    return bytes.length;
  }

  writevSync(fd, buffers, position) {
    let count = 0;
    for (const buffer of buffers) {
      count += this.writeSync(fd, buffer, 0, buffer.length, position == null ? null : position + count);
    }
    return count;
  }

  closeSync(fd) {
    this.#descriptor(fd, 'close');
    this.#descriptors.delete(fd);
  }

  futimesSync(fd, atime, mtime) {
    this.utimesSync(this.#descriptor(fd, 'futimes').name, atime, mtime);
  }

  fsyncSync(fd) {
    this.#descriptor(fd, 'fsync');
  }

  cpSync(from, to, { recursive = false, force = true, errorOnExist = false, dereference = false, verbatimSymlinks = false } = {}) {
    const source = dereference ? this.realpathSync(from) : path.resolve(this.cwd, from);
    const target = path.resolve(this.cwd, to);
    const stat = this.lstatSync(source);
    const directory = stat.isDirectory();
    if (source === target || (directory && target.startsWith(source === '/' ? '/' : source + '/'))) {
      throw error('EINVAL', 'cp', target);
    }

    if (directory) {
      if (!recursive) throw error('EISDIR', 'cp', source);
      this.mkdirSync(target, { recursive: true });
      for (const name of this.readdirSync(source)) {
        this.cpSync(path.join(source, name), path.join(target, name), {
          recursive, force, errorOnExist, dereference, verbatimSymlinks,
        });
      }
    } else {
      const existing = this.lstatSync(target, { throwIfNoEntry: false });
      if (existing && !force) {
        if (errorOnExist) throw error('EEXIST', 'cp', target);
        return;
      }
      if (stat.isSymbolicLink()) {
        const link = this.readlinkSync(source);
        if (existing) this.unlinkSync(target);
        this.mkdirSync(path.dirname(target), { recursive: true });
        this.symlinkSync(verbatimSymlinks ? link : path.resolve(path.dirname(source), link), target);
      } else {
        if (existing?.isSymbolicLink()) this.unlinkSync(target);
        const contents = this.readFileSync(source);
        this.writeFileSync(target, typeof contents === 'string' ? contents : contents.slice());
        this.chmodSync(target, stat.mode);
      }
    }
  }
}

globalThis.fs ??= new InMemoryFS();
const fs = globalThis.fs;
export default fs;
export { fs as 'module.exports' };
