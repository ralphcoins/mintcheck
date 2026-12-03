(() => {
  const dataEl = document.getElementById("run-data");
  const drawer = document.getElementById("drawer");
  if (!dataEl || !drawer) return;
  const data = JSON.parse(dataEl.textContent);
  const facts = new Map(data.facts.map((fact) => [fact.id, fact]));
  const requests = new Map(data.requests.map((request) => [request.id, request]));
  const runId = window.__RUN_ID__;
  const body = document.getElementById("drawer-body");

  const esc = (value) =>
    String(value === null || value === undefined ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");

  const providerLabel = (provider) =>
    provider === "coingecko"
      ? "Coingecko"
      : provider === "geckoterminal"
        ? "GeckoTerminal"
        : provider === "solana-rpc"
          ? "Solana RPC"
          : "derived";

  function close() {
    drawer.hidden = true;
    document.body.style.overflow = "";
  }

  function open(factId) {
    const fact = facts.get(factId);
    if (!fact) return;
    const cited = (fact.source.requests || []).map((id) => requests.get(id)).filter(Boolean);
    const rows = [];
    rows.push(`<p class="crumb">citation ${esc(fact.id)}</p>`);
    rows.push(`<h3>${esc(fact.label)}</h3>`);
    rows.push(`<p class="val">${esc(fact.display)}</p>`);
    rows.push(`<dl>
      <dt>Raw value</dt><dd>${esc(JSON.stringify(fact.raw))}</dd>
      <dt>Source</dt><dd>${esc(providerLabel(fact.provider))}</dd>
      ${fact.source.path ? `<dt>JSON path</dt><dd>${esc(fact.source.path)}</dd>` : ""}
      ${fact.source.formula ? `<dt>Formula</dt><dd>${esc(fact.source.formula)}</dd>` : ""}
      ${fact.source.inputs && fact.source.inputs.length ? `<dt>Built from</dt><dd>${esc(fact.source.inputs.join(", "))}</dd>` : ""}
    </dl>`);
    if (cited.length === 0) {
      rows.push(`<p class="muted small">This figure is policy or run metadata, defined in the agent's code; it is not an API reading.</p>`);
    }
    cited.forEach((request) => {
      rows.push(`<h3>${esc(request.id)} · ${esc(providerLabel(request.provider))} · HTTP ${esc(request.status)}</h3>
        <dl>
          <dt>URL</dt><dd><a href="${esc(request.url)}" target="_blank" rel="noopener">${esc(request.url)}</a></dd>
          <dt>Fetched</dt><dd>${esc(request.fetchedAt)}</dd>
          <dt>Bytes</dt><dd>${esc(request.bytes)}</dd>
          <dt>Tries</dt><dd>${esc(request.attempts)}</dd>
          <dt>SHA-256</dt><dd>${esc(request.sha256)}</dd>
        </dl>
        <p><a class="small" href="/run/${esc(runId)}/evidence/${esc(request.id)}">open the stored response</a></p>`);
    });
    body.innerHTML = rows.join("");
    drawer.hidden = false;
    document.body.style.overflow = "hidden";
  }

  document.addEventListener("click", (event) => {
    const target = event.target.closest(".fact");
    if (target && target.dataset.fact) {
      event.preventDefault();
      open(target.dataset.fact);
      return;
    }
    if (event.target === drawer || event.target.id === "drawer-close") close();
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") close();
  });

  const forms = document.querySelectorAll("form.big, form.quick");
  forms.forEach((form) => {
    form.addEventListener("submit", () => {
      const button = form.querySelector("button");
      if (button) {
        button.disabled = true;
        button.textContent = "Checking…";
      }
    });
  });
})();
