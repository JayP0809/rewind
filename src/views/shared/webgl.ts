/** Whether this browser can draw WebGL at all. Kept apart from the scene so a page can ask without loading the 3D engine. */
export function webglAvailable(): boolean {
  try {
    const canvas = document.createElement("canvas");
    return !!(canvas.getContext("webgl2") || canvas.getContext("webgl"));
  } catch {
    return false;
  }
}
