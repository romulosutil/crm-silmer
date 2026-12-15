const search = document.querySelector('#busca');
search?.addEventListener('input', () => {
  let count = 0;
  for (const item of document.querySelectorAll('[data-filter]')) {
    item.hidden = !item.dataset.filter.includes(
      search.value.toLocaleLowerCase('pt-BR').trim(),
    );
    if (!item.hidden) count++;
  }
  document.querySelector('#resultado').textContent =
    `${count} guias encontrados`;
});
if (globalThis.mermaid) {
  globalThis.mermaid.initialize({
    startOnLoad: false,
    securityLevel: 'strict',
    theme: 'neutral',
  });
  for (const code of document.querySelectorAll('code.language-mermaid')) {
    const details = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = 'Descrição textual do diagrama';
    details.append(summary, code.parentElement.cloneNode(true));
    const figure = document.createElement('div');
    figure.className = 'mermaid';
    figure.textContent = code.textContent;
    code.parentElement.replaceWith(figure, details);
    globalThis.mermaid
      .run({ nodes: [figure], suppressErrors: true })
      .catch(() => {
        figure.textContent = 'Diagrama disponível na descrição textual abaixo.';
        details.open = true;
      });
  }
}
