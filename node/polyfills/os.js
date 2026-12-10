const os = {
  homedir: () => '/home',
  tmpdir: () => '/tmp',
  type: () => 'Linux',
  release: () => '0',
  constants: { errno: {} },
  cpus: () => Array.from({ length: globalThis.navigator?.hardwareConcurrency || 1 }, () => ({
    model: 'Browser', speed: 0, times: { user: 0, nice: 0, sys: 0, idle: 0, irq: 0 },
  })),
};

export default os;
export { os as 'module.exports' };
