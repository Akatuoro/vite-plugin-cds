(function () {
  var g = (typeof globalThis !== 'undefined') ? globalThis : window;
  var proc = g.process || {};
  proc.env = Object.assign({}, proc.env || {}, g.__ENV__ || {});
  proc.cwd = () => '/home';
  proc.version ??= 'v24.0.0'
  g.process = proc;
  proc.stdout ??= {}
  proc.stderr ??= {}
  proc.stdin ??= {}
  proc.argv ??= ['<unknown>']

  const sT = g.setTimeout
  g.setTimeout = function setTimeout(...args) {
    const r = sT.call(this, ...args)
    return {
      ref() { return this },
      unref() { return this },
      valueOf() { return r },
    }
  }

  g.global ??= globalThis
  g.__filename = '<unknown>'
  g.__dirname = '<unknown>'
  return function(cb) { return cb }
})()
