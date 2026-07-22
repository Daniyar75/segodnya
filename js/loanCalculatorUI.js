/*
 * UI-слой калькулятора промежуточного жилищного займа (zaim-calculator.html).
 * Работает поверх чистого расчетного ядра window.LoanCalculator.
 */
(function () {
  "use strict";

  const LC = window.LoanCalculator;
  const RULE_SET = LC.DEFAULT_RULE_SET;

  const TYPE_LABELS = {
    STANDARD: "Стандарт",
    ZHENIL: "Жеңіл",
    ZHENIL_2: "Жеңіл 2",
  };

  const TYPE_EXPLANATIONS = {
    STANDARD: "Вы сразу гасите основной долг и вознаграждение. Остаток на дату перехода зависит от выбранной даты — чем она раньше, тем больше остаток уйдет в жилищный заем.",
    ZHENIL: "В период отсрочки вы платите только вознаграждение — основной долг не уменьшается. Если переход не наступит до конца отсрочки, дальше подключается погашение основного долга.",
    ZHENIL_2: "До перехода вы гарантированно погашаете ровно 50% первоначального основного долга. Платеж рассчитывается так, чтобы точно выйти на этот остаток к дате перехода.",
  };

  let state = {
    type: "STANDARD",
    method: "ANNUITY",
    advancedOpen: false,
    scheduleOpen: false,
    scheduleFilter: "ALL",
    resultTab: "before",
    lastResult: null,
  };

  const el = (id) => document.getElementById(id);

  function formatMoney(value) {
    const rounded = Math.round(value || 0);
    return rounded.toLocaleString("ru-RU").replace(/,/g, " ") + " ₸";
  }

  function formatMonthsDuration(months) {
    const y = Math.floor(months / 12);
    const m = months % 12;
    const parts = [];
    if (y > 0) parts.push(y + " г.");
    if (m > 0 || y === 0) parts.push(m + " мес.");
    return parts.join(" ");
  }

  function formatDate(date) {
    return date.toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit", year: "numeric" });
  }

  function formatPercent(value) {
    return Number(value).toFixed(2).replace(/\.00$/, "") + "%";
  }

  function debounce(fn, wait) {
    let timer = null;
    return function (...args) {
      clearTimeout(timer);
      timer = setTimeout(() => fn.apply(this, args), wait);
    };
  }

  function readParams() {
    return {
      contractAmount: Number(el("contractAmount").value) || 0,
      savingsAmount: Number(el("savingsAmount").value) || 0,
      totalTermMonths: Number(el("totalTermMonths").value) || 0,
      transitionMonths: Number(el("transitionMonths").value) || 0,
      graceMonths: Number(el("graceMonths").value) || 0,
      intermediateRate: Number(el("intermediateRate").value) || 0,
      housingRate: Number(el("housingRate").value) || 0,
      housingTermMonths: Number(el("housingTermMonths").value) || 0,
      repairAmount: Number(el("repairAmount").value) || 0,
      repaymentType: state.type,
      method: state.method,
      housingMethod: state.method,
      calculationDate: new Date(),
    };
  }

  function clearFieldErrors() {
    document.querySelectorAll(".field-error").forEach((n) => {
      n.style.display = "none";
      n.textContent = "";
    });
    document.querySelectorAll("input").forEach((n) => (n.style.borderColor = "#3a3a3a"));
  }

  function applyIssues(issues) {
    clearFieldErrors();
    const unmatched = [];
    issues.forEach((issue) => {
      const box = el("err-" + issue.field);
      if (box) {
        box.textContent = issue.message;
        box.style.display = "block";
        const input = el(issue.field);
        if (input) input.style.borderColor = "#ff5252";
      } else {
        unmatched.push(issue.message);
      }
    });
    return unmatched;
  }

  function renderTimeline(result) {
    const points = [{ label: "Сегодня", desc: TYPE_LABELS[result.type] }];
    if (result.type === "ZHENIL" && result.intermediate.graceEndMonth && result.intermediate.graceEndMonth < result.intermediate.months) {
      points.push({ label: "Окончание отсрочки", desc: formatMonthsDuration(result.intermediate.graceEndMonth) });
    }
    points.push({ label: "Переход", desc: formatDate(result.transition.date) });
    if (result.housing.months) {
      const closeDate = result.housing.schedule.length ? result.housing.schedule[result.housing.schedule.length - 1].date : result.transition.date;
      points.push({ label: "Погашение", desc: formatDate(closeDate) });
    }
    return (
      '<div class="timeline">' +
      points.map((p) => `<div class="point"><div class="label">${p.label}</div><div>${p.desc}</div></div>`).join("") +
      "</div>"
    );
  }

  function renderResultTabs(result) {
    const tabs = [
      { id: "before", label: "До перехода" },
      { id: "transition", label: "ЖСС и переход" },
      { id: "after", label: "После перехода" },
    ];
    let html = '<div class="result-tabs">';
    tabs.forEach((t) => {
      html += `<button data-restab="${t.id}" class="${state.resultTab === t.id ? "active" : ""}">${t.label}</button>`;
    });
    html += "</div>";

    html += '<div class="result-view active" id="resultViewContent">';
    if (state.resultTab === "before") {
      html += `
        <div class="main-metric">
          <div class="value">${formatMoney(result.intermediate.firstPayment)}</div>
          <div class="caption">платеж в месяц до перехода</div>
        </div>
        <div class="metrics-grid">
          <div class="metric"><div class="label">Ставка</div><div class="value">${formatPercent(result.method === "ANNUITY" ? el("intermediateRate").value : el("intermediateRate").value)}</div></div>
          <div class="metric"><div class="label">Срок до перехода</div><div class="value">${formatMonthsDuration(result.intermediate.months)}</div></div>
          <div class="metric"><div class="label">Максимальный платеж</div><div class="value">${formatMoney(result.intermediate.maxPayment)}</div></div>
          <div class="metric"><div class="label">Погашено основного долга</div><div class="value">${formatMoney(result.intermediate.principalPaid)}</div></div>
          <div class="metric"><div class="label">Начислено вознаграждение</div><div class="value">${formatMoney(result.intermediate.interestPaid)}</div></div>
          <div class="metric"><div class="label">Остаток на дату перехода</div><div class="value">${formatMoney(result.intermediate.balanceAtTransition)}</div></div>
        </div>`;
    } else if (state.resultTab === "transition") {
      html += `
        <div class="main-metric">
          <div class="value">${formatMoney(result.transition.housingLoanAmount)}</div>
          <div class="caption">расчетная сумма жилищного займа</div>
        </div>
        <div class="metrics-grid">
          <div class="metric"><div class="label">Дата перехода</div><div class="value">${formatDate(result.transition.date)}</div></div>
          <div class="metric"><div class="label">Накопления ЖСС на дату перехода</div><div class="value">${formatMoney(result.transition.jssAtTransition)}</div></div>
          <div class="metric"><div class="label">Остаток промежуточного займа</div><div class="value">${formatMoney(result.transition.intermediateBalance)}</div></div>
          <div class="metric"><div class="label">Сумма погашения промежуточного займа</div><div class="value">${formatMoney(Math.min(result.transition.intermediateBalance, result.transition.jssAtTransition))}</div></div>
        </div>`;
    } else {
      const hasHousing = result.housing.months > 0;
      html += hasHousing
        ? `
        <div class="main-metric">
          <div class="value">${formatMoney(result.housing.firstPayment)}</div>
          <div class="caption">платеж в месяц по жилищному займу</div>
        </div>
        <div class="metrics-grid">
          <div class="metric"><div class="label">Ставка</div><div class="value">${formatPercent(result.housing.rate)}</div></div>
          <div class="metric"><div class="label">Срок</div><div class="value">${formatMonthsDuration(result.housing.months)}</div></div>
          <div class="metric"><div class="label">Изменение платежа</div><div class="value">${formatMoney(result.housing.firstPayment - result.intermediate.firstPayment)}</div></div>
          <div class="metric"><div class="label">Общая переплата (обе стадии)</div><div class="value">${formatMoney(result.totals.totalOverpayment)}</div></div>
        </div>`
        : '<div class="explain-box">Сумма жилищного займа равна нулю — накоплений ЖСС достаточно для полного закрытия остатка.</div>';
    }
    html += "</div>";
    return html;
  }

  function renderSingle(result) {
    let html = "";
    if (result.eligibility.blocked) {
      const messages = result.eligibility.messages.filter((m) => m.blocking).map((m) => m.message);
      html += '<div class="error-box"><strong>Расчет недоступен:</strong><ul style="margin:6px 0 0;padding-left:18px;">' +
        messages.map((m) => `<li>${m}</li>`).join("") + "</ul></div>";
      el("resultBody").innerHTML = html;
      el("scheduleWrapper").classList.remove("open");
      return;
    }

    html += renderTimeline(result);
    html += renderResultTabs(result);
    html += `<div class="explain-box">${TYPE_EXPLANATIONS[result.type]}</div>`;

    const nonBlocking = result.eligibility.messages.filter((m) => !m.blocking);
    if (nonBlocking.length) {
      html += '<div class="warning-box">' + nonBlocking.map((m) => m.message).join("<br>") + "</div>";
    }

    el("resultBody").innerHTML = html;

    document.querySelectorAll("[data-restab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.resultTab = btn.dataset.restab;
        renderSingle(state.lastResult);
      });
    });

    renderScheduleTable(result);
  }

  function renderCompare(results) {
    const types = ["STANDARD", "ZHENIL", "ZHENIL_2"];
    let html = '<div class="compare-grid">';
    types.forEach((type) => {
      const r = results[type];
      html += `<div class="compare-card"><h3>${TYPE_LABELS[type]}</h3>`;
      if (r.eligibility.blocked) {
        const msg = r.eligibility.messages.find((m) => m.blocking);
        html += `<div class="error-box" style="margin:0;">${msg ? msg.message : "Расчет недоступен"}</div>`;
      } else {
        html += `
          <div class="row"><span>Платеж до перехода</span><strong>${formatMoney(r.intermediate.firstPayment)}</strong></div>
          <div class="row"><span>Максимальный платеж</span><strong>${formatMoney(r.intermediate.maxPayment)}</strong></div>
          <div class="row"><span>Остаток на дату перехода</span><strong>${formatMoney(r.intermediate.balanceAtTransition)}</strong></div>
          <div class="row"><span>Платеж после перехода</span><strong>${r.housing.months ? formatMoney(r.housing.firstPayment) : "—"}</strong></div>
          <div class="row"><span>Общая переплата</span><strong>${formatMoney(r.totals.totalOverpayment)}</strong></div>
        `;
      }
      html += "</div>";
    });
    html += "</div>";
    el("resultBody").innerHTML = html;
    el("scheduleWrapper").classList.remove("open");
    state.scheduleOpen = false;
  }

  function renderScheduleTable(result) {
    const tbody = el("scheduleTbody");
    const rows = [];
    result.intermediate.schedule.forEach((r) => rows.push(r));
    result.housing.schedule.forEach((r) => rows.push(r));

    const filtered = rows.filter((r) => {
      if (state.scheduleFilter === "ALL") return true;
      if (state.scheduleFilter === "INTERMEDIATE") return r.phase !== "HOUSING";
      return r.phase === "HOUSING";
    });

    tbody.innerHTML = filtered
      .map(
        (r, i) => `<tr class="phase-${r.phase}">
          <td>${i + 1}</td>
          <td>${formatDate(r.date)}</td>
          <td>${formatMoney(r.startBalance)}</td>
          <td>${formatMoney(r.payment)}</td>
          <td>${formatMoney(r.principal)}</td>
          <td>${formatMoney(r.interest)}</td>
          <td>${formatMoney(r.endBalance)}</td>
        </tr>`
      )
      .join("");
  }

  function runCalculation() {
    const params = readParams();
    const issues = LC.validateInputs(params, RULE_SET);
    const unmatched = applyIssues(issues);

    if (state.type === "COMPARE") {
      const results = LC.compare(params, RULE_SET);
      state.lastResult = null;
      renderCompare(results);
    } else {
      const result = LC.calculate(params, RULE_SET);
      state.lastResult = result;
      renderSingle(result);
    }

    if (unmatched.length) {
      const box = document.createElement("div");
      box.className = "error-box";
      box.innerHTML = unmatched.join("<br>");
      el("resultBody").prepend(box);
    }
  }

  const debouncedRecalc = debounce(runCalculation, 350);

  function syncRangeAndNumber(numberId, rangeId) {
    const num = el(numberId);
    const range = el(rangeId);
    num.addEventListener("input", () => {
      range.value = num.value;
      debouncedRecalc();
    });
    range.addEventListener("input", () => {
      num.value = range.value;
      debouncedRecalc();
    });
  }

  function setupTypeTabs() {
    document.querySelectorAll("#typeTabs button").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll("#typeTabs button").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        state.type = btn.dataset.type;
        el("graceField").style.display = state.type === "ZHENIL" || state.type === "COMPARE" ? "block" : "none";
        el("methodTabs").style.display = state.type === "COMPARE" ? "none" : "flex";
        runCalculation();
      });
    });
  }

  function setupMethodTabs() {
    document.querySelectorAll("#methodTabs button").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll("#methodTabs button").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        state.method = btn.dataset.method;
        runCalculation();
      });
    });
  }

  function setupAdvancedToggle() {
    el("advancedToggle").addEventListener("click", () => {
      state.advancedOpen = !state.advancedOpen;
      el("advancedBlock").classList.toggle("open", state.advancedOpen);
      el("advancedToggle").textContent = "Дополнительные условия " + (state.advancedOpen ? "▴" : "▾");
    });
  }

  function setupScheduleControls() {
    el("scheduleBtn").addEventListener("click", () => {
      state.scheduleOpen = !state.scheduleOpen;
      el("scheduleWrapper").classList.toggle("open", state.scheduleOpen);
    });
    el("scheduleFilter").addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-filter]");
      if (!btn) return;
      document.querySelectorAll("#scheduleFilter button").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.scheduleFilter = btn.dataset.filter;
      if (state.lastResult) renderScheduleTable(state.lastResult);
    });
    el("printBtn").addEventListener("click", () => window.print());
  }

  function setupPlainInputs() {
    ["contractAmount", "savingsAmount", "totalTermMonths", "transitionMonths", "graceMonths", "intermediateRate", "housingRate", "housingTermMonths", "repairAmount"].forEach((id) => {
      const input = el(id);
      if (input) input.addEventListener("input", debouncedRecalc);
    });
  }

  function init() {
    setupTypeTabs();
    setupMethodTabs();
    setupAdvancedToggle();
    setupScheduleControls();
    setupPlainInputs();
    syncRangeAndNumber("contractAmount", "contractAmountRange");
    syncRangeAndNumber("savingsAmount", "savingsAmountRange");
    runCalculation();
  }

  document.addEventListener("DOMContentLoaded", init);
})();
