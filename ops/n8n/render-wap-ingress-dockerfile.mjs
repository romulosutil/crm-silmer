import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const root = new URL('./', import.meta.url);

/** Render the self-contained Dockerfile pasted into the EasyPanel n8n source.
 * Same base and steps as wap-ingress-Dockerfile; sources are embedded verbatim.
 * @returns {Promise<string>} */
export async function renderWapIngressDockerfile() {
  let recipe = await readFile(new URL('wap-ingress-Dockerfile', root), 'utf8');
  for (const [filename, marker] of [
    ['wap-ingress-runtime.cjs', 'SILMER_WAP_INGRESS_RUNTIME_EOF'],
    ['wap-ingress-patch.mjs', 'SILMER_WAP_INGRESS_PATCH_EOF'],
    ['wap-workflow-hooks.cjs', 'SILMER_WAP_WORKFLOW_HOOKS_EOF'],
    ['wap-ingress-entrypoint.sh', 'SILMER_WAP_INGRESS_ENTRYPOINT_EOF'],
  ]) {
    const source = await readFile(new URL(filename, root), 'utf8');
    const target = `/opt/silmer/${filename}`;
    const copy = `COPY ${filename} ${target}\n`;
    if (
      !source.endsWith('\n') ||
      source.includes(marker) ||
      recipe.split(copy).length !== 2
    )
      throw new Error('WAP_N8N_INLINE_SOURCE_INVALID');
    recipe = recipe.replace(
      copy,
      () => `COPY <<'${marker}' ${target}\n${source}${marker}\n`,
    );
  }
  return `# syntax=docker/dockerfile:1.7
# Inline render of ops/n8n/wap-ingress-Dockerfile for EasyPanel.
${recipe}`;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  await writeFile(
    new URL('wap-ingress-Dockerfile.inline', root),
    await renderWapIngressDockerfile(),
  );
}
