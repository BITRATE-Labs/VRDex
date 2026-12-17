export function progressingRenderer(nextOutput: () => number) {
  return {
    start: async () => {},
    stop: async () => {},
    subscribe: () => () => {},
    reconcileSources: () => {},
    getInputs: () => [],
    selectSource: () => false,
    hold: () => {},
    getState: () => ({ running: true, outputMs: nextOutput() }),
  };
}

export function trackedPublication() {
  let stops = 0;
  return {
    stopCount: () => stops,
    outputs: {
      start: async () => {},
      stop: async () => {},
      stopNow: () => { stops++; },
      getState: () => ({ publishing: stops === 0 }),
    },
  };
}
