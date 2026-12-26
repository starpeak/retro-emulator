/** Downloads again after a pause: a busy server answers with an error, or with a page instead of the file, which the checksum notices. */
export async function patiently(job, attempts = 3, seconds = 20) {
  for (let left = attempts - 1; ; left--) {
    try { return await job(); } catch (e) {
      if (!left) throw e;
      console.log(`${e.message} Next attempt in ${seconds} seconds.`);
      await new Promise((r) => setTimeout(r, seconds * 1000));
    }
  }
}
