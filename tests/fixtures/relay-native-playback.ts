export function readyNativePlayback() {
  return {
    async play() {
      return true;
    },
    pause() {},
    setVolume() {},
    setMuted() {},
    update() {},
    dispose() {},
  };
}
