// A batch holds the controller queue for its entire sequence. Never retry completed steps.
export async function runBatch(steps, execute, checkpoint, results = []) {
  for (let index = 0; index < steps.length; index++) {
    try {
      await checkpoint();
      const started = Date.now();
      const result = await execute(steps[index], checkpoint);
      const entry = { index, type: steps[index].type, duration_ms: Date.now() - started, result };
      results.push(entry);
      if (result?.passed === false) return { passed: false, completed: index, failed_index: index, results };
    } catch (error) {
      if (error.code === 'CANCELLED') throw error;
      return { passed: false, completed: index, failed_index: index, results,
        error: { code: error.code || 'BROWSER_ERROR', message: error.message || String(error) } };
    }
  }
  return { passed: true, completed: steps.length, results };
}
