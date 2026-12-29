// sanjusss <8220722+sanjusss@users.noreply.github.com>, 2026-12-29
// One navigation state for desktop, mobile and setting search. Aladdin Free Public License v9.
export function bindSettingsPanel(panel, { onPage, close }) {
  const find = selector => panel.querySelector(selector);
  const content = find(".st-chatu8-content");
  const links = [...panel.querySelectorAll(".st-chatu8-nav-link")];
  const dock = find("#ch-dock");
  const more = find('[data-open="more"]');
  const search = find("#ch-search");
  const searchButton = find("#ch-search-open");
  const query = find("#ch-search-input");
  const results = find("#ch-search-results");
  const pageLabel = find("#ch-panel-page");
  const positions = new Map();
  const available = link => link.style.display !== "none";
  const title = link => link.querySelector("span").textContent;
  const pageFor = link => document.getElementById("st-chatu8-tab-" + link.dataset.tab);
  const channel = () => find("#mode").value;
  const targetOf = button => button.dataset.open === "backend" ? channel() : button.dataset.open;
  const viewport = window.visualViewport;
  const mobile = window.matchMedia("(max-width: 768px)");
  let active;
  let showingMenu = false;

  // WKWebView can shrink the visible area without changing the layout viewport.
  function fitViewport() {
    if (!mobile.matches || !viewport || viewport.scale !== 1) return;
    panel.style.setProperty("--ch-visible-height", viewport.height + "px");
    panel.style.setProperty("--ch-visible-top", viewport.offsetTop + "px");
    const field = document.activeElement;
    if (content.contains(field)) {
      const box = field.getBoundingClientRect();
      const area = content.getBoundingClientRect();
      if (box.bottom > area.bottom || box.top < area.top) field.scrollIntoView({ block: "nearest" });
    }
  }

  function open() {
    fitViewport();
    viewport?.addEventListener("resize", fitViewport);
    viewport?.addEventListener("scroll", fitViewport);
  }

  function reset() {
    viewport?.removeEventListener("resize", fitViewport);
    viewport?.removeEventListener("scroll", fitViewport);
    panel.style.removeProperty("--ch-visible-height");
    panel.style.removeProperty("--ch-visible-top");
    hideSearch();
    showMenu(false);
  }

  function showMenu(open) {
    showingMenu = open;
    panel.classList.toggle("ch-show-menu", open);
    more.setAttribute("aria-expanded", String(open));
    pageLabel.textContent = open ? "更多" : active ? title(active) : "";
    for (const btn of dock.querySelectorAll("button")) {
      const current = open ? btn === more : targetOf(btn) === active?.dataset.tab || (btn === more && !active?.classList.contains("ch-quick"));
      btn.setAttribute("aria-current", String(current));
    }
  }

  function hideSearch() {
    search.hidden = true;
    searchButton.setAttribute("aria-expanded", "false");
    query.value = "";
    results.replaceChildren();
    content.inert = false;
    find(".st-chatu8-sidebar").inert = false;
  }

  function select(tab) {
    const link = links.find(item => item.dataset.tab === tab && available(item)) || links[0];
    hideSearch();
    if (active && active !== link && !showingMenu) positions.set(active, content.scrollTop);
    if (active === link) {
      showMenu(false);
      return;
    }
    if (active) {
      active.classList.remove("active");
      active.removeAttribute("aria-current");
      pageFor(active).classList.remove("active");
    }
    active = link;
    active.classList.add("active");
    active.setAttribute("aria-current", "page");
    pageFor(active).classList.add("active");
    showMenu(false);
    if (!mobile.matches) active.scrollIntoView({ block: "nearest" });
    onPage(active.dataset.tab, pageFor(active));
    content.scrollTop = positions.get(active) || 0;
  }

  function sync() {
    for (const group of panel.querySelectorAll(".ch-nav-group")) {
      group.hidden = ![...group.querySelectorAll("a")].some(available);
    }
    if (active && !available(active)) select("main");
    const label = title(links.find(link => link.dataset.tab === channel()) || links[0]);
    find('[data-open="backend"]').title = label;
    find("#ch-go-backend").setAttribute("aria-label", "配置 " + label);
    showMenu(showingMenu && mobile.matches);
  }

  function jump(link, target) {
    select(link.dataset.tab);
    if (!target) {
      content.scrollTop = 0;
      return;
    }
    const sub = target.closest("#ch-tab-character .st-chatu8-sub-tab-content");
    if (sub) {
      const name = sub.id.slice("ch-sub-tab-".length);
      const btn = find(`.ch-role-nav [data-page="${name}"]`);
      if (btn) btn.click();
      else {
        const select = find(".ch-role-nav select");
        select.value = name;
        select.dispatchEvent(new Event("change"));
      }
    }
    for (let el = target; el && el !== content; el = el.parentElement) {
      if (el.tagName === "DETAILS") el.open = true;
      if (el.classList.contains("st-chatu8-collapsible-section")) el.classList.remove("is-collapsed");
    }
    const field = target.closest(".st-chatu8-field, .st-chatu8-field-col, .st-chatu8-settings-section") || target;
    field.scrollIntoView({ block: "center" });
    field.classList.add("ch-found");
    setTimeout(() => field.classList.remove("ch-found"), 1800);
    if (target.control && target.control.type !== "checkbox") target.control.focus({ preventScroll: true });
  }

  function searchSettings() {
    const keyword = query.value.trim().toLowerCase();
    const output = document.createDocumentFragment();
    function add(link, name, target) {
      const row = document.createElement("button");
      row.type = "button";
      const label = document.createElement("span");
      label.textContent = name;
      const page = document.createElement("small");
      page.textContent = target ? title(link) : "页面";
      row.append(label, page);
      row.onclick = () => jump(link, target);
      output.append(row);
    }
    for (const link of links.filter(available)) {
      if (title(link).toLowerCase().includes(keyword)) add(link, title(link));
      if (!keyword) continue;
      for (const el of pageFor(link).querySelectorAll("label[for], summary, h3, h4")) {
        if (el.closest("[hidden], .st-chatu8-preset-box-dropdown") || el.closest('[style*="display: none"]:not(.st-chatu8-sub-tab-content)')) continue;
        const name = el.textContent.replace(/\s+/g, " ").trim();
        if (name && name.toLowerCase().includes(keyword)) add(link, name, el);
      }
    }
    results.replaceChildren(output);
    results.scrollTop = 0;
    if (!results.childElementCount) results.textContent = "没有匹配项，试试页面名或参数名。";
  }

  for (const link of links) {
    $(link).on("click", event => {
      event.preventDefault();
      select(link.dataset.tab);
    });
  }
  find("#ch-go-backend").onclick = () => select(channel());
  dock.onclick = event => {
    const btn = event.target.closest("button");
    if (!btn) return;
    hideSearch();
    if (btn === more) {
      if (!showingMenu) positions.set(active, content.scrollTop);
      showMenu(!showingMenu);
      if (!showingMenu) content.scrollTop = positions.get(active) || 0;
    } else {
      const same = active?.dataset.tab === targetOf(btn);
      select(targetOf(btn));
      if (same) content.scrollTop = 0;
    }
  };
  searchButton.onclick = () => {
    if (!search.hidden) return hideSearch();
    showMenu(false);
    search.hidden = false;
    searchButton.setAttribute("aria-expanded", "true");
    content.inert = true;
    find(".st-chatu8-sidebar").inert = true;
    searchSettings();
    query.focus();
  };
  query.oninput = searchSettings;
  query.onkeydown = event => {
    if (event.key === "Enter" && !event.isComposing) results.firstElementChild?.click();
    if (event.key === "ArrowDown") results.firstElementChild?.focus();
  };
  find("#ch-search-cancel").onclick = () => { hideSearch(); searchButton.focus(); };
  panel.addEventListener("keydown", event => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    event.stopPropagation();
    if (!search.hidden) find("#ch-search-cancel").click();
    else if (showingMenu) showMenu(false);
    else close();
  });
  mobile.addEventListener("change", sync);
  return { sync, select, open, reset };
}
