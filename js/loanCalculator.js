/*
 * Расчетное ядро калькулятора промежуточного жилищного займа (MVP).
 * Реализует формулы и правила из BRD "Калькулятор промежуточного жилищного
 * займа" (АО «Отбасы банк», v1.1, 22.07.2026): виды погашения «Стандарт»,
 * «Жеңіл», «Жеңіл 2», методы «аннуитет» и «равные доли», переход на
 * жилищный заем.
 *
 * Работает и в браузере (window.LoanCalculator), и в Node (module.exports)
 * — второе нужно для юнит-тестов движка без DOM.
 */
(function (root, factory) {
  const mod = factory();
  if (typeof module !== "undefined" && module.exports) {
    module.exports = mod;
  }
  if (root) {
    root.LoanCalculator = mod;
  }
})(typeof window !== "undefined" ? window : globalThis, function () {
  "use strict";

  const REPAYMENT_TYPE = {
    STANDARD: "STANDARD",
    ZHENIL: "ZHENIL",
    ZHENIL_2: "ZHENIL_2",
  };

  const PAYMENT_METHOD = {
    ANNUITY: "ANNUITY",
    EQUAL_PRINCIPAL: "EQUAL_PRINCIPAL",
  };

  // Версионируемый справочник продуктовых условий (раздел 13 BRD).
  // В промышленном решении приходит из отдельного сервиса; здесь — конфиг
  // с понятной структурой, чтобы значения не были "зашиты" в логике расчета.
  const DEFAULT_RULE_SET = {
    code: "DEFAULT_RULES",
    version: "1.0.0",
    validFrom: "2026-01-01",
    validTo: null,
    intermediateLoan: {
      maxAmount: 200000000,
      minSavingsRatio: 0.5,
      defaultRateAnnualPercent: 8.5,
      termMonths: { min: 6, max: 300 },
    },
    zhenil: {
      minTermMonths: 48,
      // Диапазоны ставок и допустимая максимальная отсрочка (мес.).
      graceLimitsByRate: [
        { minRate: 7, maxRate: 8.5, maxGraceMonths: 36 },
        { minRate: 5, maxRate: 5, maxGraceMonths: 60 },
      ],
    },
    repair: {
      maxShareOfTotal: 0.2,
    },
    housing: {
      defaultRateAnnualPercent: 8.5,
      termMonths: { min: 6, max: 300 },
    },
  };

  function round2(value) {
    return Math.round((value + Number.EPSILON) * 100) / 100;
  }

  function monthlyRate(annualPercent) {
    return annualPercent / 100 / 12;
  }

  function addMonths(date, months) {
    const d = new Date(date.getTime());
    d.setMonth(d.getMonth() + months);
    return d;
  }

  function getGraceLimitMonths(ruleSet, annualPercent) {
    const band = ruleSet.zhenil.graceLimitsByRate.find(
      (b) => annualPercent >= b.minRate && annualPercent <= b.maxRate
    );
    return band ? band.maxGraceMonths : null;
  }

  // P = S * r * (1+r)^n / ((1+r)^n - 1)  — формула STD-A
  function annuityPayment(balance, r, n) {
    if (n <= 0) return 0;
    if (r === 0) return balance / n;
    const factor = Math.pow(1 + r, n);
    return (balance * r * factor) / (factor - 1);
  }

  // Сложный аннуитет «Жеңіл 2»: P = r*(S0*(1+r)^n - S0/2) / ((1+r)^n - 1)
  function zhenil2AnnuityPayment(s0, r, n) {
    if (n <= 0) return 0;
    if (r === 0) return (s0 - s0 / 2) / n;
    const factor = Math.pow(1 + r, n);
    return (r * (s0 * factor - s0 / 2)) / (factor - 1);
  }

  /**
   * Строит помесячный график аннуитетного погашения на заданный горизонт.
   * Платеж фиксируется один раз от startBalance; последний месяц
   * корректируется на остаток, чтобы избежать накопления ошибки округления.
   */
  function buildAnnuitySchedule(startBalance, r, horizonMonths, startDate, phase, targetEndBalance) {
    const target = targetEndBalance || 0;
    const payment = annuityPayment(startBalance - target, r, horizonMonths) || 0;
    const rows = [];
    let balance = startBalance;
    for (let m = 1; m <= horizonMonths; m++) {
      const interest = balance * r;
      let principal = payment - interest;
      let pay = payment;
      if (m === horizonMonths) {
        principal = balance - target;
        pay = principal + interest;
      }
      const endBalance = m === horizonMonths ? target : balance - principal;
      rows.push({
        month: m,
        date: addMonths(startDate, m),
        phase,
        startBalance: round2(balance),
        payment: round2(pay),
        principal: round2(principal),
        interest: round2(interest),
        endBalance: round2(endBalance),
      });
      balance = endBalance;
    }
    return rows;
  }

  /**
   * Погашение равными долями основного долга (STD-D / Жеңіл 2 доли).
   */
  function buildEqualPrincipalSchedule(startBalance, r, horizonMonths, startDate, phase, targetEndBalance) {
    const target = targetEndBalance || 0;
    const principalPerMonth = (startBalance - target) / horizonMonths || 0;
    const rows = [];
    let balance = startBalance;
    for (let m = 1; m <= horizonMonths; m++) {
      const interest = balance * r;
      let principal = principalPerMonth;
      if (m === horizonMonths) {
        principal = balance - target;
      }
      const payment = principal + interest;
      const endBalance = m === horizonMonths ? target : balance - principal;
      rows.push({
        month: m,
        date: addMonths(startDate, m),
        phase,
        startBalance: round2(balance),
        payment: round2(payment),
        principal: round2(principal),
        interest: round2(interest),
        endBalance: round2(endBalance),
      });
      balance = endBalance;
    }
    return rows;
  }

  /** Фаза отсрочки «Жеңіл»: платится только вознаграждение, долг не меняется. */
  function buildGraceSchedule(balance, r, months, startDate, phase) {
    const rows = [];
    for (let m = 1; m <= months; m++) {
      const interest = balance * r;
      rows.push({
        month: m,
        date: addMonths(startDate, m),
        phase,
        startBalance: round2(balance),
        payment: round2(interest),
        principal: 0,
        interest: round2(interest),
        endBalance: round2(balance),
      });
    }
    return rows;
  }

  function buildSchedule(method, startBalance, r, horizonMonths, startDate, phase, targetEndBalance) {
    return method === PAYMENT_METHOD.EQUAL_PRINCIPAL
      ? buildEqualPrincipalSchedule(startBalance, r, horizonMonths, startDate, phase, targetEndBalance)
      : buildAnnuitySchedule(startBalance, r, horizonMonths, startDate, phase, targetEndBalance);
  }

  /**
   * Валидация входных параметров (раздел 9 BRD). Возвращает список
   * сообщений с кодом VAL-xx и признаком blocking.
   */
  function validateInputs(params, ruleSet) {
    ruleSet = ruleSet || DEFAULT_RULE_SET;
    const issues = [];
    const {
      repaymentType,
      contractAmount,
      savingsAmount,
      intermediateRate,
      totalTermMonths,
      transitionMonths,
      graceMonths,
      repairAmount,
    } = params;

    if (!(contractAmount > 0)) {
      issues.push({ code: "VAL-00", field: "contractAmount", blocking: true, message: "Укажите договорную сумму больше нуля." });
    }
    if (!(savingsAmount >= 0)) {
      issues.push({ code: "VAL-00", field: "savingsAmount", blocking: true, message: "Сумма накоплений ЖСС не может быть отрицательной." });
    }

    if (contractAmount > 0 && savingsAmount < ruleSet.intermediateLoan.minSavingsRatio * contractAmount) {
      issues.push({
        code: "VAL-01",
        field: "savingsAmount",
        blocking: true,
        message: `Для промежуточного займа накопления ЖСС должны быть не менее ${(ruleSet.intermediateLoan.minSavingsRatio * 100).toFixed(0)}% договорной суммы.`,
      });
    }

    if (contractAmount > ruleSet.intermediateLoan.maxAmount) {
      issues.push({
        code: "VAL-02",
        field: "contractAmount",
        blocking: true,
        message: `Сумма превышает максимально допустимую — ${ruleSet.intermediateLoan.maxAmount.toLocaleString("ru-RU")} ₸.`,
      });
    }

    const { min: minTerm, max: maxTerm } = ruleSet.intermediateLoan.termMonths;
    if (totalTermMonths < minTerm || totalTermMonths > maxTerm) {
      issues.push({
        code: "VAL-03",
        field: "totalTermMonths",
        blocking: true,
        message: `Срок займа должен быть от ${minTerm} до ${maxTerm} месяцев.`,
      });
    }
    if (repaymentType === REPAYMENT_TYPE.ZHENIL && totalTermMonths < ruleSet.zhenil.minTermMonths) {
      issues.push({
        code: "VAL-03",
        field: "totalTermMonths",
        blocking: true,
        message: `Для «Жеңіл» минимальный срок займа — ${ruleSet.zhenil.minTermMonths} месяцев.`,
      });
    }

    if (repaymentType === REPAYMENT_TYPE.ZHENIL) {
      const limit = getGraceLimitMonths(ruleSet, intermediateRate);
      if (limit === null) {
        issues.push({
          code: "VAL-04",
          field: "intermediateRate",
          blocking: true,
          message: `«Жеңіл» недоступен при ставке ${intermediateRate}% — нет применимого правила отсрочки.`,
        });
      } else if (graceMonths > limit) {
        issues.push({
          code: "VAL-05",
          field: "graceMonths",
          blocking: true,
          message: `Максимальная отсрочка при ставке ${intermediateRate}% — ${limit} месяцев.`,
        });
      }
    }

    if (!(transitionMonths >= 1)) {
      issues.push({
        code: "VAL-07",
        field: "transitionMonths",
        blocking: true,
        message: "Плановая дата перехода должна наступать не ранее первого платежа.",
      });
    } else if (transitionMonths > totalTermMonths) {
      issues.push({
        code: "VAL-06",
        field: "transitionMonths",
        blocking: true,
        message: "Дата перехода не может быть позже окончания срока займа.",
      });
    }

    if (repairAmount && repairAmount > 0) {
      const totalSum = contractAmount;
      if (repairAmount > ruleSet.repair.maxShareOfTotal * totalSum) {
        issues.push({
          code: "VAL-08",
          field: "repairAmount",
          blocking: true,
          message: `Сумма на ремонт не должна превышать ${(ruleSet.repair.maxShareOfTotal * 100).toFixed(0)}% от суммы займа.`,
        });
      }
    }

    return issues;
  }

  function summarizePhase(rows) {
    if (!rows.length) {
      return { firstPayment: 0, maxPayment: 0, avgPayment: 0, principalPaid: 0, interestPaid: 0 };
    }
    const payments = rows.map((r) => r.payment);
    const principalPaid = round2(rows.reduce((s, r) => s + r.principal, 0));
    const interestPaid = round2(rows.reduce((s, r) => s + r.interest, 0));
    return {
      firstPayment: payments[0],
      maxPayment: round2(Math.max(...payments)),
      avgPayment: round2(payments.reduce((a, b) => a + b, 0) / payments.length),
      principalPaid,
      interestPaid,
    };
  }

  /**
   * Промежуточная фаза. Возвращает {schedule, balanceAtTransition, graceEndMonth}.
   * n (горизонт амортизации) определяется видом займа:
   *  - STANDARD: totalTermMonths (график усекается на месяце перехода);
   *  - ZHENIL: после отсрочки — (totalTermMonths - graceMonths);
   *  - ZHENIL_2: transitionMonths (баланс обязан прийти к S0/2 ровно к переходу).
   */
  function buildIntermediatePhase(params) {
    const {
      repaymentType,
      method,
      contractAmount,
      intermediateRate,
      totalTermMonths,
      transitionMonths,
      graceMonths,
      calculationDate,
    } = params;

    const r = monthlyRate(intermediateRate);
    const s0 = contractAmount;

    if (repaymentType === REPAYMENT_TYPE.ZHENIL) {
      const graceActual = Math.min(graceMonths, transitionMonths);
      const graceRows = buildGraceSchedule(s0, r, graceActual, calculationDate, "GRACE");

      if (transitionMonths <= graceMonths) {
        return { schedule: graceRows, balanceAtTransition: s0, graceEndMonth: graceActual };
      }

      const postGraceHorizon = totalTermMonths - graceMonths;
      const postGraceNeeded = transitionMonths - graceMonths;
      const fullPostGrace = buildSchedule(method, s0, r, postGraceHorizon, addMonths(calculationDate, graceMonths), "AMORTIZING", 0);
      const postGraceRows = fullPostGrace.slice(0, postGraceNeeded);
      const balanceAtTransition = postGraceRows.length ? postGraceRows[postGraceRows.length - 1].endBalance : s0;

      return {
        schedule: graceRows.concat(postGraceRows),
        balanceAtTransition,
        graceEndMonth: graceActual,
      };
    }

    if (repaymentType === REPAYMENT_TYPE.ZHENIL_2) {
      const n = transitionMonths;
      const target = s0 / 2;
      let rows;
      if (method === PAYMENT_METHOD.EQUAL_PRINCIPAL) {
        rows = buildEqualPrincipalSchedule(s0, r, n, calculationDate, "AMORTIZING", target);
      } else {
        const payment = zhenil2AnnuityPayment(s0, r, n);
        rows = [];
        let balance = s0;
        for (let m = 1; m <= n; m++) {
          const interest = balance * r;
          let principal = payment - interest;
          let pay = payment;
          if (m === n) {
            principal = balance - target;
            pay = principal + interest;
          }
          const endBalance = m === n ? target : balance - principal;
          rows.push({
            month: m,
            date: addMonths(calculationDate, m),
            phase: "AMORTIZING",
            startBalance: round2(balance),
            payment: round2(pay),
            principal: round2(principal),
            interest: round2(interest),
            endBalance: round2(endBalance),
          });
          balance = endBalance;
        }
      }
      return { schedule: rows, balanceAtTransition: target };
    }

    // STANDARD: горизонт — весь срок займа, переход усекает график.
    const fullSchedule = buildSchedule(method, s0, r, totalTermMonths, calculationDate, "AMORTIZING", 0);
    const rows = fullSchedule.slice(0, transitionMonths);
    const balanceAtTransition = rows.length ? rows[rows.length - 1].endBalance : s0;
    return { schedule: rows, balanceAtTransition };
  }

  function buildHousingPhase(params, housingLoanAmount, transitionDate) {
    const { housingRate, housingTermMonths, housingMethod } = params;
    if (!(housingLoanAmount > 0) || !(housingTermMonths > 0)) {
      return { schedule: [] };
    }
    const r = monthlyRate(housingRate);
    const rows = buildSchedule(housingMethod, housingLoanAmount, r, housingTermMonths, transitionDate, "HOUSING", 0);
    return { schedule: rows };
  }

  function projectSavingsAtTransition(params) {
    const { savingsAmount, transitionMonths, plannedContributions } = params;
    let total = savingsAmount;
    if (Array.isArray(plannedContributions)) {
      for (const c of plannedContributions) {
        if (c.month <= transitionMonths) total += c.amount;
      }
    }
    return round2(total);
  }

  /**
   * Основная точка входа: рассчитывает полный сценарий для одного вида займа.
   */
  function calculate(rawParams, ruleSet) {
    ruleSet = ruleSet || DEFAULT_RULE_SET;
    const params = Object.assign(
      {
        method: PAYMENT_METHOD.ANNUITY,
        housingMethod: rawParams.method || PAYMENT_METHOD.ANNUITY,
        graceMonths: 0,
        calculationDate: new Date(),
        housingRate: ruleSet.housing.defaultRateAnnualPercent,
        housingTermMonths: Math.max((rawParams.totalTermMonths || 0) - (rawParams.transitionMonths || 0), 12),
      },
      rawParams
    );

    const issues = validateInputs(params, ruleSet);
    const blocking = issues.filter((i) => i.blocking);
    if (blocking.length) {
      return {
        eligibility: { blocked: true, messages: issues },
        rulesVersion: ruleSet.version,
        type: params.repaymentType,
        method: params.method,
      };
    }

    const intermediate = buildIntermediatePhase(params);
    const transitionDate = addMonths(params.calculationDate, params.transitionMonths);
    const jssAtTransition = projectSavingsAtTransition(params);
    const housingLoanAmount = round2(Math.max(0, intermediate.balanceAtTransition - jssAtTransition));
    const housing = buildHousingPhase(params, housingLoanAmount, transitionDate);

    const intermediateSummary = summarizePhase(intermediate.schedule);
    const housingSummary = summarizePhase(housing.schedule);

    const totalPaid = round2(
      intermediate.schedule.reduce((s, r) => s + r.payment, 0) + housing.schedule.reduce((s, r) => s + r.payment, 0)
    );
    const totalOverpayment = round2(
      intermediateSummary.interestPaid + housingSummary.interestPaid
    );

    return {
      eligibility: { blocked: false, messages: issues },
      rulesVersion: ruleSet.version,
      type: params.repaymentType,
      method: params.method,
      intermediate: Object.assign(
        {
          schedule: intermediate.schedule,
          months: intermediate.schedule.length,
          balanceAtTransition: round2(intermediate.balanceAtTransition),
          graceEndMonth: intermediate.graceEndMonth,
        },
        intermediateSummary
      ),
      transition: {
        date: transitionDate,
        jssAtTransition,
        intermediateBalance: round2(intermediate.balanceAtTransition),
        housingLoanAmount,
      },
      housing: Object.assign(
        {
          schedule: housing.schedule,
          months: housing.schedule.length,
          rate: params.housingRate,
        },
        housingSummary
      ),
      totals: { totalPaid, totalOverpayment },
      assumptions: [
        "Начисление по месячной ставке i/12, без учета фактических дней (ACT/365).",
        "Перенос платежной даты по банковскому календарю не выполняется (MVP).",
        "Рост накоплений ЖСС учитывается только по явно заданным плановым пополнениям.",
        "Расчет предварительный и не является офертой Банка.",
      ],
    };
  }

  function compare(baseParams, ruleSet) {
    const types = [REPAYMENT_TYPE.STANDARD, REPAYMENT_TYPE.ZHENIL, REPAYMENT_TYPE.ZHENIL_2];
    const result = {};
    for (const type of types) {
      result[type] = calculate(Object.assign({}, baseParams, { repaymentType: type }), ruleSet);
    }
    return result;
  }

  return {
    REPAYMENT_TYPE,
    PAYMENT_METHOD,
    DEFAULT_RULE_SET,
    validateInputs,
    calculate,
    compare,
    getGraceLimitMonths,
    // экспортируется для юнит-тестов формул
    _internal: { annuityPayment, zhenil2AnnuityPayment, buildAnnuitySchedule, buildEqualPrincipalSchedule, buildGraceSchedule, monthlyRate },
  };
});
