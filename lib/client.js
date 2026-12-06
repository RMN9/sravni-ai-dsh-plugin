window.__ModuleLoader__.load({
	id: "@sravni-ai/dsh-plugin",
	factory: function(require) {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react = require("react");
		let react_jsx_runtime = require("react/jsx-runtime");
		let react_dom = require("react-dom");
		// src/client/format.ts
		/** 1234.56 → «1 234,6»: до одного знака после запятой, целая часть с пробелами. */
		function formatRub(value) {
			if (value === null || value === void 0 || !Number.isFinite(value)) return "—";
			return withGroups(Math.round(value * 10) / 10, 1);
		}
		/**
		* Единый формат рублей для расхода (бейдж и поповер): копеечные суммы не
		* превращаются в «0,0 ₽» — меньше копейки показываются четырьмя знаками,
		* меньше рубля и остальное — двумя.
		*/
		function formatRubSmart(value) {
			if (value === null || value === void 0 || !Number.isFinite(value)) return "—";
			if (value > 0 && value < .01) return withGroups(value, 4);
			return withGroups(value, 2);
		}
		function withGroups(value, digits) {
			const [int = "0", frac] = value.toFixed(digits).split(".");
			const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/gu, " ");
			return frac === void 0 ? grouped : `${grouped},${frac}`;
		}
		/** Токены и прочие счётчики: «12 345». */
		function count(value) {
			if (value === null || value === void 0 || !Number.isFinite(value)) return "—";
			return String(Math.round(value)).replace(/\B(?=(\d{3})+(?!\d))/gu, " ");
		}
		/** Доля в процентах: 0.42 → «42%», null → «—». */
		function percent(rate) {
			return rate === null || rate === void 0 || !Number.isFinite(rate) ? "—" : `${Math.round(rate * 100)}%`;
		}
		// src/client/logoPaths.ts
		const POLZA_PATHS = [
			"M0.516 0.151c-0.021,0 -0.038,0.017 -0.038,0.038l0 0.109c0,0.01 0.004,0.02 0.012,0.027l0.089 0.085c0.014,0.014 0.038,0.014 0.052,0l0.09 -0.085c0,0 0,0 0,0 0.007,-0.007 0.011,-0.017 0.011,-0.027l0 0 0 -0.109c0,-0.021 -0.017,-0.038 -0.038,-0.038l-0.178 0z",
			"M0.221 0.347c-0.015,0.015 -0.015,0.039 0,0.054l0.077 0.077c0.007,0.007 0.017,0.011 0.028,0.011l0.123 -0.003c0.02,0 0.037,-0.017 0.037,-0.037l0.003 -0.123c0,-0.011 -0.004,-0.021 -0.011,-0.028l-0.077 -0.077c-0.015,-0.015 -0.039,-0.015 -0.054,0l-0.126 0.126z",
			"M0.151 0.694c0,0.021 0.017,0.038 0.038,0.038l0.109 0c0.01,0 0.02,-0.004 0.027,-0.011l0.085 -0.09c0.014,-0.014 0.014,-0.038 0,-0.052l-0.085 -0.089c-0.007,-0.008 -0.017,-0.012 -0.027,-0.012l-0.109 0c-0.021,0 -0.038,0.017 -0.038,0.038l0 0.178z",
			"M0.347 0.989c0.015,0.015 0.039,0.015 0.054,0l0.077 -0.077c0.007,-0.007 0.011,-0.017 0.011,-0.028l-0.003 -0.123c0,-0.02 -0.017,-0.036 -0.037,-0.037l-0.123 -0.003c-0.011,0 -0.021,0.004 -0.028,0.011l-0.077 0.077c-0.015,0.015 -0.015,0.039 0,0.054l0.126 0.126z",
			"M0.694 1.059c0.021,0 0.038,-0.017 0.038,-0.038l0 -0.109c0,-0.01 -0.004,-0.02 -0.011,-0.027l-0.09 -0.085c-0.014,-0.014 -0.038,-0.014 -0.052,0l-0.089 0.085c-0.008,0.007 -0.012,0.017 -0.012,0.027l0 0.109c0,0.021 0.017,0.038 0.038,0.038l0.178 0z",
			"M0.989 0.863c0.015,-0.015 0.015,-0.039 0,-0.054l-0.077 -0.077c-0.007,-0.007 -0.017,-0.011 -0.028,-0.011l-0.123 0.003c-0.02,0.001 -0.036,0.017 -0.037,0.037l-0.003 0.123c0,0.011 0.004,0.021 0.011,0.028l0.077 0.077c0.015,0.015 0.039,0.015 0.054,0l0.126 -0.126z",
			"M1.059 0.516c0,-0.021 -0.017,-0.038 -0.038,-0.038l-0.109 0 0 0c-0.01,0 -0.02,0.004 -0.027,0.011 0,0 0,0 0,0.001l-0.085 0.089c-0.014,0.014 -0.014,0.038 0,0.052l0.085 0.09c0.007,0.007 0.017,0.011 0.027,0.011l0.109 0c0.021,0 0.038,-0.017 0.038,-0.038l0 -0.178z",
			"M0.49 0.605c0,-0.063 0.052,-0.115 0.115,-0.115 0.064,0 0.115,0.052 0.115,0.115 0,0.064 -0.051,0.115 -0.115,0.115 -0.063,0 -0.115,-0.051 -0.115,-0.115z",
			"M0.732 0.298l0 0c0,0.01 -0.004,0.02 -0.011,0.027 0,0 0,0 0,0.001l0.003 0.123c0.001,0.02 0.017,0.037 0.037,0.037l0.123 0.003c0.001,0 0.001,0 0.001,0 0.007,-0.007 0.017,-0.011 0.027,-0.011l0 0 0.077 -0.077c0.015,-0.015 0.015,-0.039 0,-0.054l-0.126 -0.126c-0.015,-0.015 -0.039,-0.015 -0.054,0l-0.077 0.077z"
		];
		const ROUTERAI_PATHS = ["M1.297 0.741c0,0 0,0 0,0 0,-0.074 -0.045,-0.141 -0.113,-0.169l-0.017 -0.007 0.007 -0.017c0.009,-0.023 0.014,-0.046 0.014,-0.07 0,-0.102 -0.082,-0.184 -0.184,-0.184 -0.024,0 -0.047,0.005 -0.07,0.014l-0.016 0.007 -0.008 -0.017c-0.026,-0.063 -0.086,-0.107 -0.155,-0.112l-0.014 -0.001c0,0 0,0 0,0 -0.074,0 -0.141,0.045 -0.169,0.113l-0.007 0.017 -0.017 -0.007c-0.022,-0.009 -0.046,-0.014 -0.07,-0.014 -0.101,0 -0.184,0.082 -0.184,0.184 0,0.024 0.005,0.047 0.014,0.07l0.007 0.017 -0.017 0.007c-0.068,0.028 -0.113,0.095 -0.113,0.169l0.001 0.014c0.005,0.069 0.049,0.129 0.112,0.155l0.017 0.007 -0.007 0.017c-0.009,0.023 -0.014,0.046 -0.014,0.07 0,0.102 0.082,0.184 0.184,0.184 0.024,0 0.047,-0.005 0.07,-0.014l0.017 -0.007 0.007 0.017c0.028,0.068 0.095,0.113 0.169,0.113 0.074,0 0.141,-0.045 0.169,-0.113l0.008 -0.017 0.016 0.007c0.023,0.009 0.046,0.014 0.07,0.014 0.102,0 0.184,-0.082 0.184,-0.184 0,-0.024 -0.005,-0.047 -0.014,-0.07l-0.007 -0.017 0.017 -0.007c0.068,-0.028 0.113,-0.095 0.113,-0.169 0,0 0,0 0,0l0 0zm-0.556 -0.495c0.051,0 0.095,0.031 0.113,0.076l0.03 0.073 0.074 -0.03c0.015,-0.007 0.03,-0.01 0.046,-0.01 0.068,0 0.123,0.055 0.123,0.123 0,0.016 -0.003,0.032 -0.01,0.046l-0.03 0.073 0.073 0.031c0.046,0.019 0.076,0.064 0.076,0.113 0,0 0,0 0,0l0 0 0 0.004 0 0.001c-0.002,0.047 -0.032,0.09 -0.076,0.108l-0.073 0.03 0.031 0.074c0.006,0.014 0.009,0.03 0.009,0.046 0,0.068 -0.055,0.123 -0.123,0.123 -0.016,0 -0.032,-0.003 -0.046,-0.01l-0.073 -0.03 -0.031 0.073c-0.019,0.046 -0.064,0.076 -0.113,0.076 -0.049,0 -0.094,-0.03 -0.113,-0.076l-0.03 -0.073 -0.074 0.031c-0.014,0.006 -0.03,0.009 -0.046,0.009 -0.068,0 -0.123,-0.055 -0.123,-0.123 0,-0.016 0.004,-0.032 0.01,-0.046l0.03 -0.074 -0.073 -0.03c-0.046,-0.019 -0.076,-0.064 -0.076,-0.113 0,0 0,0 0,0l0 0 0 -0.004 0 -0.001c0.002,-0.047 0.032,-0.09 0.076,-0.108l0.073 -0.03 -0.03 -0.074c-0.006,-0.014 -0.01,-0.03 -0.01,-0.046 0,-0.068 0.055,-0.123 0.123,-0.123 0.016,0 0.032,0.003 0.046,0.009l0.074 0.031 0.03 -0.073c0.019,-0.046 0.064,-0.076 0.113,-0.076l0 0zm0 0.782c-0.012,0 -0.023,0.002 -0.032,0.006l-0.08 0.033 0.033 0.079c0.013,0.032 0.045,0.053 0.079,0.053 0.035,0 0.066,-0.021 0.079,-0.053l0.033 -0.079 -0.079 -0.033c-0.011,-0.004 -0.022,-0.006 -0.033,-0.006 0,0 0,0 0,0l0 0zm-0.342 -0.056c-0.005,0.01 -0.007,0.021 -0.007,0.032 0,0.048 0.039,0.086 0.086,0.086 0.011,0 0.022,-0.002 0.032,-0.007l0.08 -0.032 -0.033 -0.08c-0.005,-0.01 -0.011,-0.019 -0.019,-0.027 -0.008,-0.008 -0.017,-0.014 -0.027,-0.019l-0.08 -0.033 -0.032 0.08 0 0zm0.572 -0.047c-0.009,0.005 -0.019,0.011 -0.027,0.019 -0.008,0.008 -0.014,0.017 -0.019,0.027l-0.032 0.08 0.079 0.032c0.01,0.005 0.021,0.007 0.032,0.007 0.048,0 0.086,-0.039 0.086,-0.086 0,-0.011 -0.002,-0.022 -0.007,-0.032l-0.032 -0.08 -0.079 0.033 -0.001 0zm-0.517 -0.184c0,-0.012 -0.002,-0.023 -0.006,-0.033l-0.033 -0.079 -0.079 0.033c-0.031,0.013 -0.051,0.042 -0.053,0.076l0 0.003c0,0.035 0.021,0.066 0.053,0.079l0.079 0.033 0.033 -0.08c0.004,-0.009 0.006,-0.02 0.006,-0.032l0 0zm0.056 -0.342c-0.01,-0.005 -0.021,-0.007 -0.032,-0.007 -0.047,0 -0.086,0.039 -0.086,0.086 0,0.011 0.002,0.022 0.007,0.032l0.032 0.08 0.08 -0.033c0.01,-0.005 0.019,-0.011 0.027,-0.019 0.008,-0.008 0.014,-0.017 0.019,-0.027l0.033 -0.08 -0.08 -0.032 0 0zm0.555 0.018c-0.016,-0.016 -0.038,-0.025 -0.061,-0.025 -0.011,0 -0.022,0.002 -0.032,0.007l-0.08 0.032 0.033 0.08c0.005,0.009 0.011,0.019 0.019,0.027 0.008,0.008 0.017,0.014 0.027,0.019l0.08 0.033 0.032 -0.08c0.005,-0.01 0.007,-0.021 0.007,-0.032 0,-0.023 -0.009,-0.045 -0.025,-0.061l0 0zm-0.324 -0.134c0,0 0,0 0,0 -0.034,0 -0.066,0.021 -0.079,0.053l-0.033 0.079 0.08 0.033c0.009,0.004 0.02,0.006 0.032,0.006 0.012,0 0.023,-0.002 0.033,-0.006l0.079 -0.033 -0.033 -0.079c-0.013,-0.032 -0.044,-0.053 -0.079,-0.053 0,0 0,0 0,0l0 0zm-0.25 0.458c0,0.017 -0.003,0.032 -0.009,0.047l-0.03 0.073 0.073 0.03c0.014,0.006 0.028,0.015 0.039,0.027 0.012,0.012 0.021,0.025 0.027,0.039l0.03 0.073 0.073 -0.03c0.015,-0.006 0.031,-0.009 0.047,-0.009 0,0 0,0 0,0 0.017,0 0.032,0.003 0.047,0.009l0.073 0.03 0.03 -0.073c0.006,-0.014 0.015,-0.027 0.027,-0.039 0.012,-0.012 0.025,-0.021 0.039,-0.027l0.073 -0.03 -0.03 -0.073c-0.006,-0.015 -0.009,-0.031 -0.009,-0.047 0,0 0,0 0,0 0,-0.017 0.003,-0.032 0.009,-0.047l0.03 -0.073 -0.073 -0.03c-0.014,-0.006 -0.028,-0.015 -0.039,-0.027 -0.011,-0.011 -0.02,-0.024 -0.027,-0.039l-0.03 -0.073 -0.073 0.03c-0.015,0.006 -0.031,0.009 -0.047,0.009 0,0 0,0 0,0 -0.017,0 -0.032,-0.003 -0.047,-0.009l-0.073 -0.03 -0.03 0.073c-0.006,0.014 -0.015,0.028 -0.027,0.039 -0.011,0.012 -0.025,0.021 -0.039,0.027l-0.073 0.03 0.03 0.073c0.006,0.015 0.009,0.03 0.009,0.047l0 0zm0.439 0c0,0.025 0.005,0.048 0.014,0.07l0.007 0.017 -0.017 0.007c-0.022,0.009 -0.042,0.022 -0.059,0.04 -0.017,0.017 -0.031,0.037 -0.04,0.059l-0.007 0.017 -0.017 -0.007c-0.022,-0.009 -0.046,-0.014 -0.07,-0.014 0,0 0,0 0,0 -0.025,0 -0.048,0.005 -0.07,0.014l-0.017 0.007 -0.007 -0.017c-0.009,-0.022 -0.023,-0.042 -0.04,-0.059 -0.017,-0.018 -0.037,-0.031 -0.059,-0.04l-0.017 -0.007 0.007 -0.017c0.009,-0.022 0.014,-0.046 0.014,-0.07 0,0 0,0 0,0 0,-0.025 -0.005,-0.048 -0.014,-0.07l-0.007 -0.017 0.017 -0.007c0.022,-0.009 0.042,-0.022 0.059,-0.04 0.018,-0.017 0.031,-0.037 0.04,-0.059l0.007 -0.017 0.017 0.007c0.022,0.009 0.046,0.014 0.07,0.014 0,0 0,0 0,0 0.025,0 0.048,-0.005 0.07,-0.014l0.017 -0.007 0.007 0.017c0.009,0.022 0.022,0.042 0.04,0.059 0.017,0.018 0.037,0.031 0.059,0.04l0.017 0.007 -0.007 0.017c-0.009,0.022 -0.014,0.046 -0.014,0.07 0,0 0,0 0,0l0 0zm0.098 0c0,0.012 0.002,0.023 0.006,0.033l0.033 0.079 0.079 -0.033c0.031,-0.013 0.052,-0.042 0.053,-0.076l0 -0.003 0 -0.007c-0.003,-0.032 -0.023,-0.06 -0.053,-0.072l-0.079 -0.033 -0.033 0.08c-0.004,0.009 -0.006,0.02 -0.006,0.032l0 0z"];
		// src/client/parts.tsx
		/** Основной знак плагина Sravni-AI — точная копия icon.svg с прозрачным фоном. */
		function SravniMark({ size = 16 }) {
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("svg", {
				width: size,
				height: size,
				viewBox: "0 0 24 24",
				"aria-hidden": "true",
				focusable: "false",
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("rect", {
					width: "24",
					height: "24",
					rx: "5.5",
					fill: "#0C0E12"
				}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("g", {
					transform: "translate(2.4, 2.4) scale(0.6)",
					children: [
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("path", {
							d: "M12 4H30L25 10H9C7.343 10 6 8.657 6 7C6 5.343 7.343 4 9 4H12Z",
							fill: "#fafafa"
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("path", {
							d: "M5 13H22L28 16L22 19H5C3.343 19 2 17.657 2 16C2 14.343 3.343 13 5 13Z",
							fill: "#6366f1"
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("path", {
							d: "M7 22H23C24.657 22 26 23.343 26 25C26 26.657 24.657 28 23 28H2L7 22Z",
							fill: "#fafafa"
						})
					]
				})]
			});
		}
		/** Polza: лаймовый знак-снежинка из polza.svg (viewBox 0 0 1.21 1.21). */
		function PolzaMark({ size = 14, style }) {
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("svg", {
				width: size,
				height: size,
				viewBox: "0 0 1.21 1.21",
				"aria-hidden": "true",
				focusable: "false",
				style: {
					flexShrink: 0,
					...style
				},
				children: POLZA_PATHS.map((d, index) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("path", {
					d,
					fill: "#B2F72A",
					fillRule: "nonzero"
				}, index))
			});
		}
		/** RouterAI: синий знак из routerai.svg (viewBox 0 0 1.482 1.482). */
		function RouterAiMark({ size = 14, style }) {
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("svg", {
				width: size,
				height: size,
				viewBox: "0 0 1.482 1.482",
				"aria-hidden": "true",
				focusable: "false",
				style: {
					flexShrink: 0,
					...style
				},
				children: ROUTERAI_PATHS.map((d, index) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("path", {
					d,
					fill: "#2D67F6",
					fillRule: "nonzero"
				}, index))
			});
		}
		/** Иконка агрегатора по идентификатору из каталога sravni-ai.ru. */
		function AggIcon({ agg, size = 14, style }) {
			if (agg === "routerai") return /* @__PURE__ */ (0, react_jsx_runtime.jsx)(RouterAiMark, {
				size,
				style
			});
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)(PolzaMark, {
				size,
				style
			});
		}
		// src/client/BalanceChip.tsx
		/** Иконки сервисов не сжимаются flex-контейнером и не мылятся. */
		const ICON_STYLE = {
			width: 14,
			height: 14,
			flexShrink: 0
		};
		/** Баланс в одну строку: «26,6 ₽», «—» — агрегатор не отдал цифру. */
		function amount(entry) {
			return entry.balanceRub === null ? "—" : `${formatRubSmart(entry.balanceRub)} ₽`;
		}
		function label(entry) {
			return `${entry.name} ${amount(entry)}`;
		}
		/** Компактно: «17,34 ₽» без дробной части (для строки из нескольких балансов). */
		function shortAmount(entry) {
			return entry.balanceRub === null ? "—" : `${compact(entry.balanceRub)} ₽`;
		}
		/** До двух знаков, целые — без копеек: 17.34 → «17,34», 0 → «0». */
		function compact(value) {
			return (Math.round(value * 100) / 100).toFixed(2).replace(/\.00$/u, "").replace(".", ",");
		}
		/** Итоговая сумма для узкого рейка: известные балансы складываются, «—» — как 0. */
		function totalAmount(entries) {
			return `${compact(entries.reduce((sum, entry) => sum + (entry.balanceRub ?? 0), 0))} ₽`;
		}
		function BalanceChip({ t, remote, wide }) {
			const [balances, setBalances] = (0, react.useState)(null);
			const [busy, setBusy] = (0, react.useState)(false);
			const alive = (0, react.useRef)(true);
			(0, react.useEffect)(() => {
				alive.current = true;
				const dispose = remote.watchBalances((next) => {
					if (alive.current) setBalances(next);
				}, (active) => {
					if (alive.current) setBusy(active);
				});
				return () => {
					alive.current = false;
					dispose();
				};
			}, [remote]);
			if (balances === null || balances.length === 0) return null;
			const title = balances.map(label).join(" · ");
			const broken = balances.some((entry) => !entry.ok);
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
				type: "button",
				className: `sr-balance${wide ? "" : " sr-narrow"}${broken ? " sr-warn" : ""}`,
				"data-sravni": "balance-chip",
				title: `${t("balanceTitle")}: ${title}`,
				"aria-label": `${t("balanceTitle")}: ${title}`,
				"aria-busy": busy,
				onClick: () => {
					remote.refreshBalances(true);
				},
				children: wide ? balances.map((entry, index) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
					className: "sr-balance-item",
					children: [
						index > 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
							className: "sr-faint",
							children: "·"
						}) : null,
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)(AggIcon, {
							agg: entry.agg,
							size: 14,
							style: ICON_STYLE
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("b", { children: shortAmount(entry) })
					]
				}, entry.agg)) : /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)(AggIcon, {
					agg: balances[0]?.agg ?? "polza",
					size: 14,
					style: ICON_STYLE
				}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("b", { children: totalAmount(balances) })] })
			});
		}
		// src/client/remote.ts
		async function request(path, body) {
			const response = await fetch(new URL(`api/sravni/${path}`, document.baseURI), body === void 0 ? { headers: { accept: "application/json" } } : {
				method: "POST",
				headers: {
					accept: "application/json",
					"content-type": "application/json"
				},
				body: JSON.stringify(body)
			});
			const payload = await response.json().catch(() => null);
			if (!response.ok || payload === null) throw new Error(payload?.error ?? `Сервер ответил ${response.status}`);
			return payload;
		}
		const IDLE_REFRESH_MS = 45e3;
		const FAILURE_REFRESH_MS = 1e4;
		const HIDDEN_CHECK_MS = 5e3;
		/** Тихий опрос балансов: сервер и сам кэширует их на 60 секунд. */
		const BALANCE_POLL_MS = 6e4;
		const BALANCE_HIDDEN_CHECK_MS = 1e4;
		/** Не чаще одного запроса балансов в 5 секунд: ответы в чате могут идти подряд. */
		const BALANCE_MIN_GAP_MS = 5e3;
		/** Состояние плагина в этой вкладке. Опрашивает сервер редко; в скрытой вкладке ждёт видимости. */
		var Remote = class {
			view = {
				state: null,
				failure: null
			};
			subscribers = /* @__PURE__ */ new Set();
			timer;
			catalogRequest;
			stopped = false;
			/** Балансы активных агрегаторов: общий источник для плашки в сайдбаре. */
			balances = null;
			balancesBusy = false;
			balanceWatchers = 0;
			balanceTimer;
			balanceLoad;
			balanceLoadedAt = 0;
			balanceListeners = /* @__PURE__ */ new Set();
			read = () => this.view;
			subscribe = (subscriber) => {
				this.subscribers.add(subscriber);
				return () => {
					this.subscribers.delete(subscriber);
				};
			};
			/** Запустить опрос; возвращает остановку. */
			run() {
				this.pull();
				return () => {
					this.stopped = true;
					clearTimeout(this.timer);
				};
			}
			async pull() {
				clearTimeout(this.timer);
				if (document.hidden) {
					this.schedule(HIDDEN_CHECK_MS);
					return;
				}
				try {
					this.publish({
						state: await request("state"),
						failure: null
					});
				} catch (error) {
					this.publish({
						...this.view,
						failure: error instanceof Error ? error.message : String(error)
					});
				}
				this.schedule(this.view.failure === null ? IDLE_REFRESH_MS : FAILURE_REFRESH_MS);
			}
			schedule(delayMs) {
				if (this.stopped) return;
				this.timer = setTimeout(() => {
					this.pull();
				}, delayMs);
			}
			publish(view) {
				this.view = view;
				for (const subscriber of this.subscribers) subscriber();
			}
			/** Последние известные балансы; null — ещё не получены. */
			readBalances = () => this.balances;
			subscribeBalances = (listener) => {
				this.balanceListeners.add(listener);
				return () => {
					this.balanceListeners.delete(listener);
				};
			};
			publishBalances(next, busy) {
				const changed = this.balances !== next || this.balancesBusy !== busy;
				this.balances = next;
				this.balancesBusy = busy;
				if (changed) for (const listener of this.balanceListeners) listener();
			}
			/**
			* Подписаться на балансы и включить тихий опрос для всех, кто их показывает.
			* Подписки живут на уровне плагина: плашка в сайдбаре и раздел настроек
			* читают один и тот же источник, а опрос один на вкладку.
			* @param onChange - новые балансы.
			* @param onBusy - идёт запрос (для `aria-busy`).
			* @returns остановка подписки; последняя подписка выключает опрос.
			*/
			watchBalances(onChange, onBusy) {
				const sync = () => {
					const value = this.balances;
					if (value !== null) onChange(value);
					onBusy(this.balancesBusy);
				};
				this.balanceWatchers += 1;
				this.balanceListeners.add(sync);
				sync();
				if (this.balanceWatchers === 1) this.startBalancePolling();
				let active = true;
				return () => {
					if (!active) return;
					active = false;
					this.balanceListeners.delete(sync);
					this.balanceWatchers -= 1;
					if (this.balanceWatchers === 0) this.stopBalancePolling();
				};
			}
			startBalancePolling() {
				this.refreshBalances(false);
				const tick = () => {
					clearTimeout(this.balanceTimer);
					if (document.hidden) {
						this.balanceTimer = setTimeout(tick, BALANCE_HIDDEN_CHECK_MS);
						return;
					}
					this.refreshBalances(false);
					this.balanceTimer = setTimeout(tick, BALANCE_POLL_MS);
				};
				this.balanceTimer = setTimeout(tick, BALANCE_POLL_MS);
				document.addEventListener("visibilitychange", this.onBalanceVisibility);
			}
			stopBalancePolling() {
				clearTimeout(this.balanceTimer);
				this.balanceTimer = void 0;
				document.removeEventListener("visibilitychange", this.onBalanceVisibility);
			}
			onBalanceVisibility = () => {
				if (document.hidden || this.balanceWatchers === 0) return;
				clearTimeout(this.balanceTimer);
				this.refreshBalances(false);
				this.balanceTimer = setTimeout(() => {
					if (this.balanceWatchers > 0) this.onBalanceVisibility();
				}, BALANCE_POLL_MS);
			};
			/**
			* Перечитать балансы.
			* @param force - перепроверить вопреки кэшу сервера (клик по плашке).
			*   Без `force` частые обращения склеиваются: текущий запрос или свежие
			*   данные отдаются сразу, не доходя до агрегаторов.
			*/
			refreshBalances(force = false) {
				if (this.stopped) return Promise.resolve();
				if (!force && this.balanceLoad !== void 0) return this.balanceLoad;
				if (!force && this.balances !== null && Date.now() - this.balanceLoadedAt < BALANCE_MIN_GAP_MS) return Promise.resolve();
				this.publishBalances(this.balances, true);
				const load = this.balances_(force).finally(() => {
					if (this.balanceLoad === load) this.balanceLoad = void 0;
					this.publishBalances(this.balances, false);
				});
				this.balanceLoad = load;
				return load;
			}
			async balances_(force) {
				try {
					this.balances = await this.balancesOf(force);
					this.balanceLoadedAt = Date.now();
				} catch {}
			}
			/**
			* Ответ в чате закончился (сессия перешла из «работает» в «готова»):
			* расход агрегаторов изменил баланс — плашка его перечитывает.
			* @param listener - вызывается после завершения ответа.
			* @returns отписка.
			*/
			onTurnComplete(listener) {
				this.turnListeners.add(listener);
				return () => {
					this.turnListeners.delete(listener);
				};
			}
			turnListeners = /* @__PURE__ */ new Set();
			/** Уведомить, что ответ в чате завершён (вызывает отслеживание сессий в index.tsx). */
			notifyTurnComplete() {
				for (const listener of this.turnListeners) listener();
			}
			/** Вариант выбора провайдера/агрегатора на модель: `auto:agent`, `auto:chat`, `<agg>:<provider>` или null. */
			setChoice = async (model, choice) => {
				await request("state", {
					model,
					choice
				});
				await this.pull();
			};
			/**
			* Мультивыбор провайдеров модели в порядке приоритета (пустой список — «Авто»).
			*/
			setProviders = async (model, providers) => {
				await request("state", {
					model,
					providers
				});
				await this.pull();
			};
			/** Опции настроек: 152-ФЗ, служебная модель, переключатели и приоритет агрегаторов, набор моделей пикера. */
			setOptions = async (patch) => {
				await request("state", patch);
				await this.pull();
				if (patch.aggregators !== void 0 || patch.only152fz !== void 0) await this.reloadCatalog();
			};
			/** Проверить ключ агрегатора; принятый ключ сервер сразу сохраняет в хранилище. */
			balanceCheck = async (agg, key) => {
				const reply = await request("balance-check", {
					agg,
					key
				});
				if (reply.saved) {
					await this.pull();
					await this.reloadCatalog();
				}
				return reply;
			};
			/** Удалить сохранённый ключ агрегатора из хранилища учётных данных. */
			async removeKey(agg) {
				await request("key-remove", { agg });
				await this.pull();
				await this.reloadCatalog();
			}
			/** Каталог запрашивается один раз за жизнь вкладки. */
			catalog() {
				this.catalogRequest ??= request("catalog").then((reply) => {
					if (reply.error !== void 0 && reply.error !== null && reply.error !== "") throw new Error(reply.error);
					return reply.models;
				});
				this.catalogRequest.catch(() => {
					this.catalogRequest = void 0;
				});
				return this.catalogRequest;
			}
			/** Перечитать каталог: варианты выбора зависят от включённых агрегаторов и фильтра 152-ФЗ. */
			reloadCatalog() {
				this.catalogRequest = void 0;
				return this.catalog();
			}
			/** Дата последнего обновления каталога и ошибка (если сеть не ответила). */
			catalogStatus = async () => request("catalog-status");
			/**
			* Проверить обновления (последний релиз GitHub).
			* Сервер дедуплицирует одновременные проверки и сам кэширует результат.
			*/
			checkUpdates = async () => {
				const reply = await request("updates-check", {});
				return {
					status: reply.status,
					current: this.view.state?.update.current ?? "",
					version: reply.version,
					url: reply.url,
					message: reply.message
				};
			};
			/**
			* Форс-обновление каталога с sravni-ai.ru (игнорирует TTL кэша сервера).
			* Возвращает новый статус: дату обновления или ошибку сети.
			*/
			refreshCatalog = async () => request("catalog-refresh", {});
			/** Расход сессии: null — вызовов моделей ещё не было. */
			async spendOf(sessionId) {
				return (await request(`spend?session=${encodeURIComponent(sessionId)}`)).spend;
			}
			/**
			* Балансы активных агрегаторов (только включённые и с сохранённым ключом).
			*
			* Сервер сам кэширует обращения к агрегаторам на 60 секунд, поэтому частые
			* вызовы — после ответа в чате или по клику — не превращаются в шквал
			* запросов к аккаунт-API. `force` перепроверяет баланс вопреки кэшу.
			*/
			async balancesOf(force = false) {
				return (await request(`balances${force ? "?refresh=1" : ""}`)).balances;
			}
		};
		function useRemote(remote) {
			return (0, react.useSyncExternalStore)(remote.subscribe, remote.read);
		}
		// src/client/SessionCost.tsx
		const POLL_MS = 4e3;
		const HIDDEN_RECHECK_MS = 6e3;
		/** С какого объёма подсказка о низком попадании в кэш становится уместной. */
		const BIG_CONTEXT_TOKENS = 5e4;
		const LOW_CACHE_RATE = .5;
		function isLowCache(spend) {
			return spend.tokens.input + spend.tokens.cacheRead + spend.tokens.cacheWrite >= BIG_CONTEXT_TOKENS && spend.cacheHitRate !== null && spend.cacheHitRate < LOW_CACHE_RATE;
		}
		function SessionCost({ t, remote, sessionId }) {
			const [spend, setSpend] = (0, react.useState)(null);
			const [clicked, setClicked] = (0, react.useState)(false);
			const [hovered, setHovered] = (0, react.useState)(false);
			const anchor = (0, react.useRef)(null);
			const open = clicked || hovered;
			(0, react.useEffect)(() => {
				setSpend(null);
				if (sessionId === void 0) return;
				let alive = true;
				let timer;
				let lastCalls = 0;
				const tick = async () => {
					if (document.hidden) {
						if (alive) timer = setTimeout(() => {
							tick();
						}, HIDDEN_RECHECK_MS);
						return;
					}
					try {
						const next = await remote.spendOf(sessionId);
						if (alive) {
							setSpend(next);
							const calls = next?.calls ?? 0;
							if (calls > lastCalls) remote.notifyTurnComplete();
							lastCalls = calls;
						}
					} catch {}
					if (alive) timer = setTimeout(() => {
						tick();
					}, POLL_MS);
				};
				tick();
				const visible = () => {
					if (!document.hidden) {
						clearTimeout(timer);
						tick();
					}
				};
				document.addEventListener("visibilitychange", visible);
				return () => {
					alive = false;
					clearTimeout(timer);
					document.removeEventListener("visibilitychange", visible);
				};
			}, [sessionId, remote]);
			(0, react.useEffect)(() => {
				if (!open) return;
				const outside = (event) => {
					if (anchor.current?.contains(event.target)) return;
					setClicked(false);
					setHovered(false);
				};
				const escape = (event) => {
					if (event.key !== "Escape") return;
					setClicked(false);
					setHovered(false);
				};
				document.addEventListener("pointerdown", outside);
				document.addEventListener("keydown", escape);
				return () => {
					document.removeEventListener("pointerdown", outside);
					document.removeEventListener("keydown", escape);
				};
			}, [open]);
			if (spend === null || spend.calls === 0) return null;
			const models = Object.entries(spend.models ?? {}).sort(([, a], [, b]) => b.rub - a.rub);
			const low = isLowCache(spend);
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
				className: `sr-cost${low ? " sr-warn" : ""}`,
				ref: anchor,
				"data-sravni": "session-cost",
				onPointerEnter: () => {
					setHovered(true);
				},
				onPointerLeave: () => {
					setHovered(false);
				},
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("button", {
					type: "button",
					"aria-expanded": open,
					title: t("costTitle"),
					onClick: () => {
						setClicked((value) => !value);
					},
					children: [
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)(SravniMark, { size: 13 }),
						"≈ ",
						formatRubSmart(spend.rub),
						" ₽"
					]
				}), open ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					className: "sr-sheet",
					role: "dialog",
					"aria-label": t("costTitle"),
					children: [
						/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("dl", { children: [
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("dt", { children: t("costTitle") }),
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("dd", { children: [
								"≈ ",
								formatRubSmart(spend.rub),
								" ₽"
							] }),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("dt", { children: t("costLast") }),
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("dd", { children: [formatRubSmart(spend.lastRub), " ₽"] }),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("dt", { children: t("costCache") }),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("dd", { children: percent(spend.cacheHitRate) }),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("dt", { children: t("costCalls") }),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("dd", { children: count(spend.calls) }),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("dt", { children: t("costInput") }),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("dd", { children: count(spend.tokens.input) }),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("dt", { children: t("costCacheRW") }),
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("dd", { children: [
								count(spend.tokens.cacheRead),
								" / ",
								count(spend.tokens.cacheWrite)
							] }),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("dt", { children: t("costOutput") }),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("dd", { children: count(spend.tokens.output) }),
							(spend.tokens.reasoning ?? 0) > 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("dt", { children: t("costReasoning") }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("dd", { children: count(spend.tokens.reasoning) })] }) : null
						] }),
						models.length === 0 ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("ul", { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("li", { children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
							className: "sr-faint",
							children: t("costModels")
						}) }), models.map(([model, share]) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("li", { children: [
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: "sr-clip",
								children: model
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", { children: [share.calls, "×"] }),
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("b", { children: [formatRubSmart(share.rub), " ₽"] })
						] }, model))] }),
						spend.unpriced > 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
							className: "sr-caution",
							children: t("costUnpriced", { count: spend.unpriced })
						}) : null,
						low ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
							className: "sr-caution",
							children: t("costLowCache")
						}) : null,
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
							className: "sr-faint",
							children: t("costNote")
						})
					]
				}) : null]
			});
		}
		// src/client/SettingsPage.tsx
		/** Выполнить действие и показать его ошибку рядом, а не потерять в консоли. */
		function useAction() {
			const [busy, setBusy] = (0, react.useState)(false);
			const [error, setError] = (0, react.useState)(null);
			const run = (action) => {
				setBusy(true);
				setError(null);
				action().catch((problem) => {
					setError(problem instanceof Error ? problem.message : String(problem));
				}).finally(() => {
					setBusy(false);
				});
			};
			return {
				busy,
				error,
				run
			};
		}
		function Panel({ title, hint, children }) {
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
				className: "sr-panel",
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h3", { children: title }),
					hint === void 0 ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						className: "sr-note",
						children: hint
					}),
					children
				]
			});
		}
		/** Компактный вывод остатка баланса и лимита ключа после проверки. */
		function BalanceLine({ t, reply }) {
			if (reply.revoked) return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
				className: "sr-alert",
				children: t("aggRevoked")
			});
			const balance = reply.balance;
			const key = reply.key;
			if (reply.ok && balance === null && key === null) return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
				className: "sr-note",
				children: t("aggModelsOk")
			});
			if (!reply.ok && balance === null && key === null) return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("p", {
				className: "sr-caution",
				children: [t("aggFail"), reply.errors.length === 0 ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
					className: "sr-faint",
					children: [" ", reply.errors.join(" · ")]
				})]
			});
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: "sr-agg-figs",
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", { children: [
						t("aggBalance"),
						": ",
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("b", { children: balance?.amountRub ?? (balance?.available === null || balance?.available === void 0 ? "—" : `${formatRub(balance.available)} ₽`) }),
						balance?.available === null || balance?.available === void 0 ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
							className: "sr-faint",
							children: [" · ", t("aggAvailable", { amount: `${formatRub(balance.available)} ₽` })]
						})
					] }),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", { children: [
						t("aggKeyLimit"),
						": ",
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("b", { children: key?.limitRub ?? (key?.limit === null || key?.limit === void 0 ? "∞" : `${formatRub(key.limit)} ₽`) }),
						key?.remainingRub === null || key?.remainingRub === void 0 ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
							className: "sr-faint",
							children: [" · ", t("aggKeyLimitOf", { amount: `${key.remainingRub} ₽` })]
						})
					] }),
					key?.usageDaily === null || key?.usageDaily === void 0 ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
						className: "sr-faint",
						children: t("aggKeyUsage", { amount: `${formatRub(key.usageDaily)} ₽` })
					})
				]
			});
		}
		function Aggregators({ t, remote, state }) {
			const [keys, setKeys] = (0, react.useState)({});
			const [replies, setReplies] = (0, react.useState)({});
			const [checking, setChecking] = (0, react.useState)(null);
			const [removing, setRemoving] = (0, react.useState)(null);
			const action = useAction();
			const toggle = (agg, enabled) => {
				action.run(() => remote.setOptions({ aggregators: { [agg]: enabled } }));
			};
			/** «Проверить и сохранить»: проверка и запись ключа в хранилище — одной кнопкой. */
			const check = (agg) => {
				const key = (keys[agg] ?? "").trim();
				if (key === "") return;
				setChecking(agg);
				remote.balanceCheck(agg, key).then((reply) => {
					setReplies((current) => ({
						...current,
						[agg]: reply
					}));
					if (reply.saved) setKeys((current) => ({
						...current,
						[agg]: ""
					}));
				}, (problem) => {
					setReplies((current) => ({
						...current,
						[agg]: {
							agg,
							ok: false,
							revoked: false,
							verifiedBy: null,
							saved: false,
							saveError: null,
							balance: null,
							key: null,
							errors: [problem instanceof Error ? problem.message : String(problem)]
						}
					}));
				}).finally(() => {
					setChecking(null);
				});
			};
			const remove = (agg) => {
				setRemoving(agg);
				remote.removeKey(agg).then(() => {
					setKeys((current) => ({
						...current,
						[agg]: ""
					}));
					setReplies((current) => {
						const next = { ...current };
						delete next[agg];
						return next;
					});
				}, (problem) => {
					setReplies((current) => ({
						...current,
						[agg]: {
							agg,
							ok: false,
							revoked: false,
							verifiedBy: null,
							saved: false,
							saveError: null,
							balance: null,
							key: null,
							errors: [problem instanceof Error ? problem.message : String(problem)]
						}
					}));
				}).finally(() => {
					setRemoving(null);
				});
			};
			const priority = state.prefs.aggPriority.length > 0 ? state.prefs.aggPriority : state.aggregators.map((agg) => agg.id);
			const ordered = (0, react.useMemo)(() => {
				const rank = new Map(priority.map((agg, index) => [agg, index]));
				return [...state.aggregators].sort((a, b) => (rank.get(a.id) ?? a.id.length) - (rank.get(b.id) ?? b.id.length));
			}, [state.aggregators, priority.join(",")]);
			const move = (agg, delta) => {
				const list = ordered.map((entry) => entry.id);
				const index = list.indexOf(agg);
				const target = index + delta;
				if (index < 0 || target < 0 || target >= list.length) return;
				[list[index], list[target]] = [list[target], list[index]];
				action.run(() => remote.setOptions({ aggPriority: list }));
			};
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(Panel, {
				title: t("aggTitle"),
				hint: t("aggHint"),
				children: [
					ordered.map((agg, index) => {
						const checked = state.prefs.aggregators[agg.id] ?? agg.configEnabled;
						const reply = replies[agg.id];
						const busy = action.busy || checking === agg.id || removing === agg.id;
						return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: "sr-agg",
							"data-sravni": agg.id,
							children: [
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: "sr-agg-head",
									children: [
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)(AggIcon, {
											agg: agg.id,
											size: 14
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
											className: "sr-line",
											style: { cursor: "pointer" },
											children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
												className: "sr-check",
												type: "checkbox",
												checked,
												"aria-label": `${agg.name}: ${t("aggEnabled")}`,
												disabled: action.busy,
												onChange: (event) => {
													toggle(agg.id, event.target.checked);
												}
											}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("b", { children: agg.name })]
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
											className: "sr-faint sr-clip",
											children: agg.baseURL
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
											className: "sr-agg-tools",
											children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
												type: "button",
												className: "sr-btn sr-btn-prio",
												disabled: busy || index === 0,
												title: t("aggUp"),
												"aria-label": `${agg.name}: ${t("aggUp")}`,
												"data-sravni": "agg-up",
												onClick: () => {
													move(agg.id, -1);
												},
												children: "↑"
											}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
												type: "button",
												className: "sr-btn sr-btn-prio",
												disabled: busy || index === ordered.length - 1,
												title: t("aggDown"),
												"aria-label": `${agg.name}: ${t("aggDown")}`,
												"data-sravni": "agg-down",
												onClick: () => {
													move(agg.id, 1);
												},
												children: "↓"
											})]
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
											className: "sr-faint",
											style: { marginLeft: "auto" },
											children: [
												agg.keyPresent ? `${t("aggKeyPresent")} ${agg.keyHint ?? "••••"}` : t("aggKeyMissing"),
												" · ",
												agg.models === 0 ? t("aggNoModels") : `${agg.models}`
											]
										})
									]
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: "sr-line",
									children: [
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
											className: "sr-input sr-fill",
											type: "password",
											autoComplete: "off",
											spellCheck: false,
											placeholder: t("aggKeyHolder"),
											"aria-label": `${agg.name}: ${t("aggKeyHolder")}`,
											value: keys[agg.id] ?? "",
											onChange: (event) => {
												const value = event.target.value;
												setKeys((current) => ({
													...current,
													[agg.id]: value
												}));
											},
											onKeyDown: (event) => {
												if (event.key === "Enter") check(agg.id);
											}
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
											type: "button",
											className: "sr-btn sr-primary",
											disabled: busy || (keys[agg.id] ?? "").trim() === "",
											onClick: () => {
												check(agg.id);
											},
											children: checking === agg.id ? t("aggChecking") : t("aggCheck")
										}),
										agg.keyPresent ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
											type: "button",
											className: "sr-btn",
											disabled: busy,
											"data-sravni": "key-remove",
											onClick: () => {
												remove(agg.id);
											},
											children: removing === agg.id ? t("aggRemoving") : t("aggRemove")
										}) : null
									]
								}),
								reply === void 0 ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)(BalanceLine, {
									t,
									reply
								}),
								reply?.saved === true ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
									className: "sr-ok",
									children: t("aggSaved")
								}) : null,
								reply?.saveError === null || reply?.saveError === void 0 ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
									className: "sr-alert",
									children: reply.saveError
								})
							]
						}, agg.id);
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						className: "sr-note",
						children: t("aggHintExtra")
					}),
					action.error === null ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						className: "sr-alert",
						children: action.error
					})
				]
			});
		}
		function Options({ t, remote, state, catalog }) {
			const action = useAction();
			const models = (0, react.useMemo)(() => [...catalog ?? []].sort((a, b) => a.name.localeCompare(b.name, "ru")), [catalog]);
			const known = state.sideModel === "auto" || models.some((row) => row.id === state.sideModel);
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(Panel, {
				title: t("optionsTitle"),
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
						className: "sr-line",
						style: { cursor: "pointer" },
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
							className: "sr-check",
							type: "checkbox",
							checked: state.only152fz,
							disabled: action.busy,
							"data-sravni": "only152fz",
							onChange: (event) => {
								const value = event.target.checked;
								action.run(() => remote.setOptions({ only152fz: value }));
							}
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
							className: "sr-fill",
							children: [
								t("only152fz"),
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("br", {}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
									className: "sr-faint",
									children: t("only152fzHint")
								})
							]
						})]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
						className: "sr-line",
						style: { cursor: "pointer" },
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
							className: "sr-check",
							type: "checkbox",
							checked: state.prefs.crossAggFallback === true,
							disabled: action.busy,
							"data-sravni": "cross-agg-fallback",
							onChange: (event) => {
								const value = event.target.checked;
								action.run(() => remote.setOptions({ crossAggFallback: value }));
							}
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
							className: "sr-fill",
							children: [
								t("crossFallback"),
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("br", {}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
									className: "sr-faint",
									children: t("crossFallbackHint")
								})
							]
						})]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
						style: {
							display: "grid",
							gap: 6
						},
						children: [
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: t("sideModel") }),
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("select", {
								className: "sr-choice",
								"data-sravni": "side-model",
								value: state.sideModel,
								disabled: action.busy,
								onChange: (event) => {
									const value = event.target.value;
									action.run(() => remote.setOptions({ sideModel: value === "auto" ? null : value }));
								},
								children: [
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
										value: "auto",
										children: t("sideAuto")
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
										value: "disabled",
										children: t("sideDisabled")
									}),
									known || state.sideModel === "auto" ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
										value: state.sideModel,
										children: state.sideModel
									}),
									models.map((row) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("option", {
										value: row.id,
										children: [row.vendor === "" ? row.name : `${row.vendor}: ${row.name}`, row.variants[0] === void 0 ? "" : ` · ${row.variants[0].label}`]
									}, row.id))
								]
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: "sr-note",
								children: t("sideModelHint")
							})
						]
					}),
					action.error === null ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						className: "sr-alert",
						children: action.error
					})
				]
			});
		}
		/** Название агрегатора в интерфейсе (клиентская копия без серверных импортов). */
		const AGG_TITLES = {
			polza: "Polza",
			routerai: "RouterAI"
		};
		/** Стоимость 1М токенов чат-запроса: копия chatCost из каталога без node-импортов. */
		function chatCostClient(p) {
			return .75 * (p.tok_in ?? 0) + .25 * (p.tok_out ?? 0);
		}
		/** Короткая ставка: «вход / выход», ₽ за 1М токенов. */
		function shortPrice(p) {
			const rub = (value) => value === null ? "—" : `${formatRub(value)} ₽`;
			return `${rub(p.tok_in)} / ${rub(p.tok_out)}`;
		}
		/** Полный тариф: «вход / кэш / выход», ₽ за 1М токенов. */
		function fullPrice(p) {
			const rub = (value) => value === null ? "—" : `${formatRub(value)} ₽`;
			return `${rub(p.tok_in)} / кэш ${rub(p.tok_cache)} / ${rub(p.tok_out)}`;
		}
		function ModelRow({ t, remote, row, checked, providers, onToggle }) {
			const action = useAction();
			const [choice, setChoice] = (0, react.useState)(row.active);
			(0, react.useEffect)(() => {
				setChoice(row.active);
			}, [row.active]);
			const [open, setOpen] = (0, react.useState)(false);
			const menuRef = (0, react.useRef)(null);
			const buttonRef = (0, react.useRef)(null);
			/** Координаты меню у кнопки: рендерим в body с position:fixed, чтобы список
			* тарифов не обрезался контейнером «Только отмеченные» с его overflow. */
			const [pos, setPos] = (0, react.useState)(null);
			const place = (0, react.useCallback)(() => {
				const button = buttonRef.current;
				if (button === null) return;
				const rect = button.getBoundingClientRect();
				const width = Math.max(rect.width, 460);
				const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 12));
				const below = window.innerHeight - rect.bottom;
				if (below >= 220 || rect.top < 260) setPos({
					top: rect.bottom + 4,
					left,
					maxHeight: below - 16,
					above: false
				});
				else setPos({
					top: Math.max(8, rect.top - 4),
					left,
					maxHeight: rect.top - 16,
					above: true
				});
			}, []);
			(0, react.useEffect)(() => {
				if (!open) {
					setPos(null);
					return;
				}
				place();
				const onDown = (event) => {
					const target = event.target;
					if (menuRef.current !== null && !menuRef.current.contains(target) && buttonRef.current?.contains(target) !== true) setOpen(false);
				};
				const close = (event) => {
					if (event.target instanceof Node && menuRef.current?.contains(event.target)) return;
					setOpen(false);
				};
				window.addEventListener("mousedown", onDown);
				window.addEventListener("scroll", close, true);
				window.addEventListener("resize", close);
				return () => {
					window.removeEventListener("mousedown", onDown);
					window.removeEventListener("scroll", close, true);
					window.removeEventListener("resize", close);
				};
			}, [open, place]);
			const autos = (0, react.useMemo)(() => row.variants.filter((variant) => variant.auto), [row.variants]);
			const offers = (0, react.useMemo)(() => row.variants.filter((variant) => !variant.auto), [row.variants]);
			const selected = (0, react.useMemo)(() => new Set(providers), [providers]);
			const manual = providers.length > 0;
			const chosen = (0, react.useMemo)(() => offers.filter((variant) => selected.has(variant.id)), [offers, selected]);
			/** Выпадающий список: авто-режимы сбрасывают ручные отметки. */
			const pickAuto = (id) => {
				setChoice(id);
				setOpen(false);
				action.run(async () => {
					if (manual) await remote.setProviders(row.id, []);
					await remote.setChoice(row.id, id);
				});
			};
			/** Клик по чекбоксу провайдера: отметить или снять; пустой список — назад к «Авто». */
			const toggleProvider = (id) => {
				const next = selected.has(id) ? providers.filter((item) => item !== id) : [...providers, id];
				action.run(async () => {
					await remote.setProviders(row.id, next);
					if (next.length === 0 && row.active !== "") await remote.setChoice(row.id, null);
				});
			};
			let buttonLabel;
			if (!manual) buttonLabel = choice === "auto:agent" ? "Авто (кэш)" : "Авто";
			else if (chosen.length === 1) buttonLabel = `${chosen[0].name} · ${shortPrice(chosen[0].prices)}`;
			else {
				const min = Math.min(...chosen.map((variant) => chatCostClient(variant.prices)));
				buttonLabel = `Выбрано: ${chosen.length} (от ${formatRub(min)} ₽)`;
			}
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: "sr-row sr-model",
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
					className: "sr-check",
					type: "checkbox",
					checked,
					"aria-label": row.name,
					onChange: (event) => {
						onToggle(row.id, event.target.checked);
					}
				}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					className: "sr-model-body",
					children: [
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
							className: "sr-clip",
							children: row.vendor === "" ? row.name : `${row.vendor}: ${row.name}`
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
							className: "sr-faint sr-mono sr-clip",
							children: row.id
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: "sr-tags",
							children: [
								row.reasoning ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
									className: "sr-tag",
									children: t("modelReasoning")
								}) : null,
								row.tools ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
									className: "sr-tag",
									children: t("modelTools")
								}) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
									className: "sr-tag sr-tag-warn",
									children: t("modelNoTools")
								}),
								row.fz152 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
									className: "sr-tag sr-tag-fz",
									children: "152-ФЗ"
								}) : null
							]
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: "sr-dd",
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("button", {
								type: "button",
								ref: buttonRef,
								className: "sr-dd-btn",
								"data-sravni": "provider-dd",
								"aria-haspopup": "listbox",
								"aria-expanded": open,
								"aria-label": `${row.name}: ${t("variantLabel")}`,
								disabled: action.busy || row.variants.length === 0,
								onClick: () => {
									setOpen((value) => !value);
								},
								children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
									className: "sr-dd-label",
									children: buttonLabel
								}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
									className: "sr-dd-caret",
									"aria-hidden": "true",
									children: "▾"
								})]
							}), open && pos !== null ? (0, react_dom.createPortal)(/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: "sr-dd-menu",
								ref: menuRef,
								role: "listbox",
								"aria-label": t("providersLabel"),
								style: {
									position: "fixed",
									zIndex: 1e5,
									top: pos.above ? void 0 : pos.top,
									bottom: pos.above ? window.innerHeight - pos.top : void 0,
									left: pos.left,
									width: "max-content",
									maxWidth: "calc(100vw - 24px)",
									maxHeight: Math.max(120, pos.maxHeight),
									overflowY: "auto"
								},
								children: [
									autos.map((variant) => {
										const active = !manual && choice === variant.id;
										return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("button", {
											type: "button",
											className: `sr-dd-row${active ? " sr-dd-row-on" : ""}`,
											role: "option",
											"aria-selected": active,
											title: variant.label,
											onClick: () => {
												pickAuto(variant.id);
											},
											children: [
												/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
													className: `sr-dd-dot${active ? " sr-dd-dot-on" : ""}`,
													"aria-hidden": "true"
												}),
												/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
													className: "sr-dd-name",
													children: variant.name
												}),
												/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
													className: "sr-faint sr-dd-price",
													children: variant.id === "auto:agent" ? fullPrice(variant.prices) : shortPrice(variant.prices)
												})
											]
										}, variant.id);
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
										className: "sr-dd-sep",
										"aria-hidden": "true"
									}),
									offers.map((variant) => {
										const on = selected.has(variant.id);
										return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("button", {
											type: "button",
											className: `sr-dd-row${on ? " sr-dd-row-on" : ""}`,
											role: "option",
											"aria-selected": on,
											disabled: action.busy,
											onClick: () => {
												toggleProvider(variant.id);
											},
											children: [
												/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
													className: "sr-check",
													type: "checkbox",
													checked: on,
													tabIndex: -1,
													readOnly: true,
													"aria-hidden": "true"
												}),
												/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
													className: "sr-dd-name",
													children: [
														variant.name,
														/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
															className: "sr-faint",
															children: [" · ", AGG_TITLES[variant.agg ?? ""] ?? variant.agg]
														}),
														variant.agg === void 0 || variant.agg === null ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)(AggIcon, {
															agg: variant.agg,
															size: 12,
															style: {
																display: "inline-block",
																verticalAlign: "-2px",
																marginLeft: 4
															}
														})
													]
												}),
												/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
													className: "sr-faint sr-dd-price",
													children: fullPrice(variant.prices)
												})
											]
										}, variant.id);
									})
								]
							}), document.body) : null]
						}),
						action.error === null ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
							className: "sr-alert",
							children: action.error
						})
					]
				})]
			});
		}
		function Models({ t, remote, state, catalog, catalogFailure, catalogStatus, onRefresh }) {
			const [query, setQuery] = (0, react.useState)("");
			const [onlyMarked, setOnlyMarked] = (0, react.useState)(false);
			const [draft, setDraft] = (0, react.useState)(null);
			const action = useAction();
			const [cooling, setCooling] = (0, react.useState)(false);
			const coolTimer = (0, react.useRef)(null);
			(0, react.useEffect)(() => () => {
				if (coolTimer.current !== null) clearTimeout(coolTimer.current);
			}, []);
			const refresh = () => {
				if (cooling) return;
				action.run(async () => {
					await onRefresh();
					setCooling(true);
					if (coolTimer.current !== null) clearTimeout(coolTimer.current);
					coolTimer.current = setTimeout(() => {
						setCooling(false);
						coolTimer.current = null;
					}, 15e3);
				});
			};
			const all = (0, react.useMemo)(() => catalog ?? [], [catalog]);
			const effective = (0, react.useMemo)(() => draft ?? state.prefs.enabledModels, [draft, state.prefs.enabledModels]);
			const chosen = (0, react.useMemo)(() => new Set(effective), [effective]);
			const filtered = (0, react.useMemo)(() => {
				const needle = query.trim().toLowerCase();
				let rows = needle === "" ? all : all.filter((row) => `${row.id} ${row.name} ${row.vendor}`.toLowerCase().includes(needle));
				if (onlyMarked) rows = rows.filter((row) => chosen.has(row.id));
				return rows;
			}, [
				all,
				query,
				onlyMarked,
				chosen
			]);
			const visible = filtered.slice(0, 200);
			const toggle = (id, enabled) => {
				const next = enabled ? chosen.has(id) ? [...effective] : [...effective, id] : effective.filter((item) => item !== id);
				setDraft(next);
				action.run(() => remote.setOptions({ enabledModels: next }));
			};
			const clearAll = () => {
				if (chosen.size === 0) return;
				setDraft([]);
				action.run(() => remote.setOptions({ enabledModels: [] }));
			};
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(Panel, {
				title: t("modelsTitle"),
				hint: t("modelsHint"),
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "sr-line",
						children: [
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
								className: "sr-input sr-fill",
								placeholder: t("modelsSearch"),
								"aria-label": t("modelsSearch"),
								value: query,
								onChange: (event) => {
									setQuery(event.target.value);
								}
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: "sr-faint",
								children: catalog === null ? t("modelsLoading") : t("modelsShown", {
									shown: visible.length,
									total: filtered.length
								})
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
								className: "sr-line",
								style: { cursor: "pointer" },
								children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
									className: "sr-check",
									type: "checkbox",
									checked: onlyMarked,
									"aria-label": t("modelsOnlyMarked"),
									"data-sravni": "only-marked",
									onChange: (event) => {
										setOnlyMarked(event.target.checked);
									}
								}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
									className: "sr-faint",
									children: t("modelsOnlyMarked")
								})]
							}),
							chosen.size === 0 ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: "sr-btn",
								"data-sravni": "models-clear",
								disabled: action.busy,
								onClick: () => {
									clearAll();
								},
								children: t("modelsClearAll")
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: "sr-btn",
								"data-sravni": "catalog-refresh",
								disabled: action.busy || cooling,
								title: cooling ? t("modelsRefreshCooldown") : t("modelsRefreshHint"),
								onClick: () => {
									refresh();
								},
								children: action.busy ? t("modelsRefreshing") : t("modelsRefresh")
							})
						]
					}),
					catalogStatus?.error ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("p", {
						className: "sr-alert",
						children: [
							t("modelsError"),
							": ",
							catalogStatus.error
						]
					}) : catalogStatus?.fetchedAt ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						className: "sr-note",
						children: t("catalogUpdatedAt", { at: new Date(catalogStatus.fetchedAt).toLocaleString("ru-RU") })
					}) : null,
					action.error === null ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						className: "sr-alert",
						children: action.error
					}),
					catalogFailure === null ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						className: "sr-alert",
						children: catalogFailure
					}),
					catalog !== null && filtered.length === 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						className: "sr-note",
						children: t("modelsEmpty")
					}) : null,
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: "sr-rows sr-tall",
						"data-sravni": "models",
						children: visible.map((row) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)(ModelRow, {
							t,
							remote,
							row,
							checked: chosen.has(row.id),
							providers: state.prefs.modelProviders[row.id] ?? [],
							onToggle: toggle
						}, row.id))
					})
				]
			});
		}
		function Updates({ t, remote, state }) {
			const [busy, setBusy] = (0, react.useState)(false);
			const [result, setResult] = (0, react.useState)(null);
			const [error, setError] = (0, react.useState)(null);
			const status = busy ? { status: "checking" } : result ?? state.update;
			const open = (url) => {
				window.open(url, "_blank", "noopener,noreferrer");
			};
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(Panel, {
				title: t("updateTitle"),
				hint: t("updateHint"),
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "sr-line",
						"data-sravni": "updates",
						children: [
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: "sr-faint",
								children: t("updateCurrentVersion", { current: state.update.current })
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: "sr-btn",
								"data-sravni": "updates-check",
								disabled: busy,
								onClick: () => {
									setBusy(true);
									setError(null);
									remote.checkUpdates().then(setResult, (problem) => {
										setError(problem instanceof Error ? problem.message : String(problem));
									}).finally(() => {
										setBusy(false);
									});
								},
								children: busy ? t("updateChecking") : t("updateCheck")
							}),
							status.status === "available" && status.url !== null ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: "sr-btn sr-primary",
								"data-sravni": "update-open",
								title: t("updateOpenHint"),
								"aria-label": `${t("updateOpen", { version: status.version ?? "" })}. ${t("updateOpenHint")}`,
								onClick: () => {
									open(status.url);
								},
								children: t("updateOpen", { version: status.version ?? "" })
							}) : null
						]
					}),
					status.status === "current" ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						className: "sr-ok",
						children: t("update_current", { current: status.current })
					}) : null,
					status.status === "available" ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						className: "sr-ok",
						children: t("update_available", {
							version: status.version ?? "",
							current: status.current
						})
					}) : null,
					status.status === "error" ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						className: "sr-alert",
						children: t("update_error", { message: status.message })
					}) : null,
					error === null ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						className: "sr-alert",
						children: error
					})
				]
			});
		}
		function SettingsPage({ t, remote }) {
			const { state, failure } = useRemote(remote);
			const [catalog, setCatalog] = (0, react.useState)(null);
			const [catalogFailure, setCatalogFailure] = (0, react.useState)(null);
			const [catalogStatus, setCatalogStatus] = (0, react.useState)(null);
			/** Дата последнего обновления каталога и ошибка — для строки у кнопки. */
			(0, react.useEffect)(() => {
				remote.catalogStatus().then(setCatalogStatus, () => {});
			}, [remote]);
			/** Загрузить каталог заново: успех — строки, ошибка — текст для блока «Модели». */
			const loadCatalog = (0, react.useCallback)(() => {
				return remote.reloadCatalog().then((rows) => {
					setCatalog(rows);
					setCatalogFailure(null);
				}, (problem) => {
					setCatalogFailure(problem instanceof Error ? problem.message : String(problem));
				});
			}, [remote]);
			/** Обновить каталог с sravni-ai.ru: форс-запрос, затем перечитать строки и статус. */
			const refreshCatalog = (0, react.useCallback)(() => {
				return remote.refreshCatalog().then((next) => {
					setCatalogStatus(next);
					return loadCatalog().then(() => next);
				});
			}, [remote, loadCatalog]);
			(0, react.useEffect)(() => {
				loadCatalog();
			}, [loadCatalog]);
			const signature = state === null ? "" : `${state.prefs.enabledModels.join(",")}|${state.only152fz}|${JSON.stringify(state.prefs.aggregators)}`;
			const seenSignature = (0, react.useRef)(null);
			(0, react.useEffect)(() => {
				if (signature === "") return;
				if (seenSignature.current === null) {
					seenSignature.current = signature;
					return;
				}
				if (seenSignature.current === signature) return;
				seenSignature.current = signature;
				loadCatalog();
			}, [loadCatalog, signature]);
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: "sr-page",
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("header", {
						className: "sr-head",
						children: [
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)(SravniMark, { size: 40 }),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h2", { children: t("heading") }),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", { children: t("lead") })
						]
					}),
					failure === null ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						className: "sr-alert",
						children: failure
					}),
					state === null ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)(Aggregators, {
							t,
							remote,
							state
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)(Options, {
							t,
							remote,
							state,
							catalog
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)(Models, {
							t,
							remote,
							state,
							catalog,
							catalogFailure,
							catalogStatus,
							onRefresh: refreshCatalog
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)(Panel, {
							title: t("billingTitle"),
							children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
								className: "sr-note",
								children: t("billingBody")
							})
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)(Updates, {
							t,
							remote,
							state
						})
					] })
				]
			});
		}
		// src/client/styles.ts
		const ACCENT = "#2d67f6";
		const SHEET = `
.sr-page{display:grid;gap:18px;width:100%;max-width:100%;box-sizing:border-box;overflow-x:hidden;padding-bottom:28px;font:var(--dsw-font-s-14);color:var(--dsw-alias-label-primary)}
.sr-head{display:grid;grid-template-columns:auto 1fr;column-gap:12px;align-items:center;color:var(--dsw-alias-label-primary)}
.sr-head h2{margin:0;font:var(--dsw-font-l-20)}
.sr-head p{margin:0;grid-column:2;color:var(--dsw-alias-label-secondary)}
.sr-panel{display:grid;gap:12px;padding:16px;border-radius:var(--dsw-radius-md);border:1px solid var(--dsw-alias-settings-card-stroke);background:var(--dsw-alias-settings-card-fill)}
.sr-panel>h3{margin:0;font:var(--dsw-font-s-strong-14)}
.sr-note{margin:0;font:var(--dsw-font-xs-13);color:var(--dsw-alias-label-secondary)}
.sr-faint{font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-tertiary)}
.sr-alert{margin:0;font:var(--dsw-font-xs-13);color:var(--dsw-alias-state-error-primary)}
.sr-caution{margin:0;font:var(--dsw-font-xs-13);color:var(--dsw-alias-state-warn-label)}
.sr-ok{margin:0;font:var(--dsw-font-xs-13);color:var(--dsw-alias-state-success-primary)}
.sr-line{display:flex;flex-wrap:wrap;align-items:center;gap:8px;min-width:0;max-width:100%}
.sr-line>*{min-width:0;max-width:100%}
.sr-line>.sr-fill{flex:1 1 160px;min-width:0}
.sr-clip{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%}
.sr-input{height:34px;min-width:0;max-width:100%;box-sizing:border-box;padding:0 10px;font:inherit;color:inherit;border-radius:var(--dsw-radius-sm);border:1px solid var(--dsw-alias-border-l3);background:var(--dsw-alias-bg-layer-1)}
.sr-input:focus{outline:none;border-color:${ACCENT}}
.sr-choice{height:34px;min-width:0;max-width:100%;box-sizing:border-box;padding:0 8px;font:inherit;color:inherit;border-radius:var(--dsw-radius-sm);border:1px solid var(--dsw-alias-border-l3);background:var(--dsw-alias-bg-layer-1)}
.sr-btn{display:inline-flex;align-items:center;gap:6px;height:32px;min-width:0;max-width:100%;box-sizing:border-box;padding:0 12px;font:inherit;color:inherit;border-radius:var(--dsw-radius-sm);border:1px solid var(--dsw-alias-border-l3);background:var(--dsw-alias-bg-layer-1);cursor:pointer}
.sr-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.sr-btn:disabled{opacity:.45;cursor:default}
.sr-btn.sr-primary{color:#fff;border-color:${ACCENT};background:${ACCENT}}
.sr-btn.sr-small{height:26px;padding:0 9px;font:var(--dsw-font-xxs-12)}
.sr-check{width:16px;height:16px;margin:0;flex:none;accent-color:${ACCENT}}
.sr-agg{display:grid;gap:8px;padding:12px;border-radius:var(--dsw-radius-sm);border:1px solid var(--dsw-alias-border-l3);background:var(--dsw-alias-bg-layer-1);min-width:0}
.sr-agg-head{display:flex;flex-wrap:wrap;align-items:center;gap:8px;min-width:0}
.sr-agg-head>b{font:var(--dsw-font-s-strong-14)}
.sr-agg-figs{display:flex;flex-wrap:wrap;gap:14px;font:var(--dsw-font-xs-13);color:var(--dsw-alias-label-secondary)}
.sr-agg-figs b{font-weight:500;color:var(--dsw-alias-label-primary)}
.sr-agg-tools{display:inline-flex;gap:4px;flex:none}
.sr-btn.sr-btn-prio{width:26px;height:26px;padding:0;justify-content:center;font:var(--dsw-font-xxs-12)}
.sr-mono{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:var(--dsw-font-xxs-12)}
.sr-chips{display:flex;flex-wrap:wrap;gap:4px;min-width:0}
.sr-chip{all:unset;display:inline-flex;align-items:center;gap:5px;height:22px;padding:0 8px;border-radius:11px;font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l2);cursor:pointer;max-width:100%}
.sr-chip:hover:not(:disabled){color:var(--dsw-alias-label-primary);border-color:${ACCENT}}
.sr-chip:disabled{opacity:.45;cursor:default}
.sr-chip.sr-chip-on{color:var(--dsw-alias-label-primary);border-color:${ACCENT};background:var(--dsw-alias-bg-layer-1)}
.sr-chip>b{font:var(--dsw-font-xxs-12);min-width:14px;height:14px;display:inline-flex;align-items:center;justify-content:center;border-radius:7px;color:#fff;background:${ACCENT}}
.sr-chip-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sr-model .sr-choice{min-width:15em}
/* Выпадающий список тарифов модели: кнопка-дропдаун с поповером. */
.sr-dd{position:relative;display:inline-flex;max-width:100%}
.sr-dd-btn{all:unset;display:inline-flex;align-items:center;gap:8px;height:30px;box-sizing:border-box;min-width:0;max-width:100%;padding:0 10px;border-radius:var(--dsw-radius-sm);font:var(--dsw-font-xs-13);color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l3);cursor:pointer}
.sr-dd-btn:hover:not(:disabled),.sr-dd-btn[aria-expanded=true]{border-color:${ACCENT}}
.sr-dd-btn:disabled{opacity:.45;cursor:default}
.sr-dd-label{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.sr-dd-caret{flex:none;color:var(--dsw-alias-label-tertiary)}
.sr-dd-menu{position:absolute;z-index:100000;top:calc(100% + 4px);left:0;width:max-content;min-width:min(420px,calc(100vw - 48px));max-width:calc(100vw - 48px);box-sizing:border-box;display:grid;gap:2px;padding:6px;border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l3);box-shadow:0 12px 32px rgba(0,0,0,.18)}
.sr-dd-row{all:unset;display:flex;align-items:center;gap:8px;box-sizing:border-box;width:100%;min-width:0;padding:5px 8px;border-radius:var(--dsw-radius-sm);font:var(--dsw-font-xs-13);color:var(--dsw-alias-label-primary);cursor:pointer}
.sr-dd-row:hover{background:var(--dsw-alias-interactive-bg-hover)}
.sr-dd-row:focus-visible{outline:2px solid ${ACCENT}}
.sr-dd-row-on{background:var(--dsw-alias-bg-layer-2)}
.sr-dd-row>.sr-check{flex:none}
.sr-dd-dot{flex:none;width:12px;height:12px;margin:0 2px;border-radius:7px;border:1.5px solid var(--dsw-alias-label-tertiary)}
.sr-dd-dot-on{border-color:${ACCENT};background:${ACCENT};box-shadow:inset 0 0 0 2.5px var(--dsw-alias-bg-layer-1)}
.sr-dd-name{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sr-dd-name>.sr-faint{white-space:nowrap}
.sr-dd-price{flex:none;font:var(--dsw-font-xxs-12)}
.sr-dd-sep{height:1px;margin:3px 4px;background:var(--dsw-alias-border-l2)}
.sr-rows{display:grid;border-radius:var(--dsw-radius-sm);border:1px solid var(--dsw-alias-border-l3);overflow:hidden}
.sr-rows.sr-tall{max-height:420px;overflow-y:auto}
.sr-row{display:grid;grid-template-columns:auto minmax(0,1fr) auto;align-items:center;gap:10px;padding:8px 10px}
.sr-row+.sr-row{border-top:1px solid var(--dsw-alias-border-l2)}
.sr-row:hover{background:var(--dsw-alias-interactive-bg-hover)}
label.sr-row{cursor:pointer}
label.sr-row.sr-model{grid-template-columns:auto minmax(0,1fr);align-items:start}
.sr-model-body{display:grid;gap:4px;min-width:0}
.sr-tags{display:flex;flex-wrap:wrap;gap:4px}
.sr-tag{display:inline-flex;align-items:center;height:18px;padding:0 6px;border-radius:9px;font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-2)}
.sr-tag.sr-tag-warn{color:var(--dsw-alias-state-warn-label)}
.sr-tag.sr-tag-fz{color:var(--dsw-alias-state-success-primary)}
.sr-cost{position:relative;display:inline-flex}
.sr-cost>button{all:unset;display:inline-flex;align-items:center;gap:5px;height:24px;padding:0 9px;border-radius:12px;cursor:pointer;white-space:nowrap;font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l2)}
.sr-cost>button:hover,.sr-cost>button[aria-expanded=true]{color:var(--dsw-alias-label-primary);border-color:${ACCENT}}
.sr-cost.sr-warn>button{color:var(--dsw-alias-state-warn-label)}
.sr-sheet{position:absolute;z-index:60;right:0;bottom:calc(100% + 8px);width:320px;max-width:calc(100vw - 24px);box-sizing:border-box;display:grid;gap:8px;padding:12px 14px;border-radius:var(--dsw-radius-md);font:var(--dsw-font-xs-13);color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l3);box-shadow:0 12px 32px rgba(0,0,0,.18)}
.sr-sheet dl{display:grid;grid-template-columns:1fr auto;gap:4px 14px;margin:0}
.sr-sheet dt{color:var(--dsw-alias-label-secondary)}
.sr-sheet dd{margin:0;text-align:right;font-weight:500}
.sr-sheet ul{display:grid;gap:2px;margin:0;padding:6px 0 0;list-style:none;border-top:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary)}
.sr-sheet li{display:flex;gap:8px}
.sr-sheet li>span{flex:1;min-width:0}
.sr-balance{all:unset;cursor:pointer;display:flex;align-items:center;gap:8px;box-sizing:border-box;flex:1 1 auto;min-width:0;overflow:hidden;padding:6px 8px;border-radius:var(--dsw-radius-sm);white-space:nowrap;text-overflow:ellipsis;font:var(--dsw-font-xs-13);color:var(--dsw-alias-label-secondary)}
.sr-balance:hover,.sr-balance[aria-busy=true]{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.sr-balance>svg{flex:none}
.sr-balance>.sr-grow{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;text-align:left}
.sr-balance>b{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;font-weight:500;color:var(--dsw-alias-label-primary)}
.sr-balance-item{display:inline-flex;align-items:center;gap:5px;min-width:0}
.sr-balance.sr-narrow{flex:0 0 auto;justify-content:center;gap:5px}
.sr-balance.sr-warn{color:var(--dsw-alias-state-warn-label)}
.sr-balance.sr-warn>b{color:var(--dsw-alias-state-warn-label)}
`;
		/** Подключить стили. Атрибуты data-plugin* — соглашение harness: по ним он снимает стили выгруженного плагина. */
		function mountStyles(owner) {
			const element = document.createElement("style");
			element.dataset["plugin"] = owner;
			element.dataset["pluginCss"] = `${owner}/styles`;
			element.textContent = SHEET;
			document.head.append(element);
			return () => {
				element.remove();
			};
		}
		// src/client/texts.ts
		const NAMESPACE = "sravni";
		const russian = {
			section: "Sravni-AI",
			heading: "Sravni-AI",
			lead: "Универсальный плагин для OpenAI-совместимых агрегаторов. Позволяет использовать актуальную базу доступных моделей, провайдеров и их тарифы.",
			aggTitle: "Настройка сервисов",
			aggHint: "Конфигурация доступных агрегаторов подгружается с нашего сайта sravni-ai.ru. Введите свой API-key в соответствующее поле и нажмите «Проверить и сохранить». Ключ сохранится в защищённом хранилище DeepSeek Harness после того, как агрегатор его примет.",
			aggHintExtra: "Если хотите добавить поддержку OpenAI-совместимого агрегатора, пришлите на почту info@sravni-ai.ru необходимую информацию и тестовый API-key.",
			aggEnabled: "Включён",
			aggUp: "Выше в приоритете (основной — верхний)",
			aggDown: "Ниже в приоритете (резервный)",
			aggKeyPresent: "Ключ:",
			aggKeyMissing: "Ключ не задан",
			aggKeyHolder: "Вставьте ключ агрегатора",
			aggCheck: "Проверить и сохранить",
			aggChecking: "Проверяю…",
			aggSaved: "Ключ принят и сохранён в хранилище.",
			aggModelsOk: "Ключ принят: агрегатор отдал список моделей.",
			aggRemove: "Удалить ключ",
			aggRemoving: "Удаляю…",
			aggBalance: "Баланс",
			aggAvailable: "доступно {amount}",
			aggKeyLimit: "Лимит ключа",
			aggKeyLimitOf: "остаток {amount}",
			aggKeyUsage: "расход за сутки {amount}",
			aggRevoked: "Ключ отклонён агрегатором.",
			aggFail: "Ключ не подтверждён — он не сохранён.",
			aggNoModels: "моделей нет",
			optionsTitle: "Опции и служебная модель сжатия",
			only152fz: "Только 152-ФЗ",
			only152fzHint: "Скрывает всех провайдеров, у которых недоступна поддержка 152-ФЗ.",
			crossFallback: "Фолбек между агрегаторами при нулевом балансе",
			crossFallbackHint: "Если у активного агрегатора закончились средства, запрос прозрачно уходит к следующему по приоритету агрегатору с ключом и положительным балансом.",
			sideModel: "Служебная модель",
			sideModelHint: "Служебная модель сжимает длинный контекст и придумывает названия сессий. Не влияет на ответы. Позволяет экономить денежные средства. Можно выбрать автоматический подбор, зафиксировать конкретную модель вручную или отключить (тогда будет использоваться встроенная модель DSH).",
			sideAuto: "Авто — самая дешёвая с кэшем",
			sideDisabled: "Не использовать (отключена — используется встроенная в DSH)",
			modelsTitle: "Модели и провайдеры",
			modelsHint: "Через поиск найдите нужную модель и отметьте, если планируете работать с ней. Авто (кэш) — автоматический выбор дешёвого провайдера с поддержкой кэша. Авто — выбирает автоматически дешёвого провайдера. Уровень рассуждений (при его наличии) конфигурируется непосредственно в сессии.",
			modelsSearch: "Название, производитель или идентификатор",
			modelsShown: "Показано {shown} из {total}",
			modelsLoading: "Загружаю каталог…",
			modelsEmpty: "Подходящих моделей нет.",
			modelsOnlyMarked: "Только отмеченные",
			modelsClearAll: "Снять все",
			modelsRefresh: "Обновить каталог",
			modelsRefreshHint: "Подгружает доступные модели, провайдеры и их цены с нашего сайта sravni-ai.ru.",
			modelsRefreshing: "Обновляю…",
			modelsRefreshCooldown: "Каталог только что обновлялся — подождите немного.",
			catalogUpdatedAt: "Каталог обновлён: {at}",
			modelsError: "Каталог загрузить не удалось",
			modelReasoning: "думает",
			modelTools: "инструменты",
			modelNoTools: "без инструментов",
			variantLabel: "Тариф и провайдер",
			providersLabel: "Тарифы провайдеров. Отметьте одного — запрос пойдёт только через него; нескольких — фолбек строго между отмеченными от дешёвого к дорогому",
			providerSelected: "Приоритет {index}",
			billingTitle: "Учёт расходов и баланс",
			billingBody: "Расчёт ведётся по количеству токенов и тарифу, актуальному на момент старта сессии (база цен на sravni-ai.ru обновляется каждые несколько часов). Расчёт носит исключительно справочный характер и может отличаться от реального списания (если изменился тариф, отключилось кэширование или сработал фолбек между провайдерами). Реальный остаток средств подтягивается по API после каждого завершённого ответа в чате (и обновляется по клику на баланс в сайдбаре).",
			updateTitle: "Обновления плагина",
			updateHint: "Плагин раз в 12 часов проверяет последний релиз на GitHub (или по кнопке ниже).",
			updateCheck: "Проверить обновления",
			updateChecking: "Проверяю…",
			update_current: "Установлена актуальная версия {current}.",
			update_available: "Доступна версия {version} (установлена {current}).",
			update_idle: "",
			update_error: "{message}",
			updateOpen: "Обновить · {version}",
			updateOpenHint: "Откроет страницу релиза на GitHub. Скачайте архив новой версии и переустановите плагин вручную.",
			updateCurrentVersion: "Версия: {current}",
			saved: "Сохранено",
			saveError: "Сохранить не удалось",
			costTitle: "Расход за сессию",
			balanceTitle: "Баланс агрегаторов",
			costLast: "Последний запрос",
			costCache: "Попадание в кэш (%)",
			costCalls: "Запросов",
			costInput: "Новые входные токены",
			costCacheRW: "Из кэша / запись",
			costOutput: "Токены ответа",
			costReasoning: "из них reasoning",
			costModels: "По моделям",
			costNote: "Справочный расчёт по токенам и тарифу на старт сессии (обновляем базу каждые несколько часов). Может отличаться при смене тарифа, промахе кэша или фолбеке; реальный баланс обновляется после каждого ответа.",
			costLowCache: "Попадание в кэш низкое при большом контексте — каждый запрос читает контекст по полной цене входа.",
			costUnpriced: "Запросов без цены в каталоге: {count}",
			error: "Ошибка"
		};
		const DICTIONARIES = {
			ru: russian,
			en: russian,
			zh: russian
		};
		// src/client/index.tsx
		const name = "sravni-ai-ui";
		const inject = ["slots", "locale"];
		const PACKAGE = "@sravni-ai/dsh-plugin";
		function apply(ctx) {
			ctx.effect(() => ctx.locale.register(NAMESPACE, DICTIONARIES), "sravni-ai: тексты");
			ctx.effect(() => mountStyles(PACKAGE), "sravni-ai: стили");
			const t = ctx.locale.bind(NAMESPACE);
			const remote = new Remote();
			ctx.effect(() => remote.run(), "sravni-ai: состояние");
			const shared = () => ({
				t,
				remote
			});
			const placements = [
				{
					slot: "settings.section",
					options: {
						name: "settings.section",
						id: "sravni",
						order: 5,
						locale: NAMESPACE,
						label: () => t("section"),
						inject: shared
					},
					component: SettingsPage
				},
				{
					slot: "settings.section.icon",
					options: {
						name: "settings.section.icon",
						id: "sravni"
					},
					component: ({ size }) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)(SravniMark, { size })
				},
				{
					slot: "conversation.composer.dock",
					options: {
						name: "conversation.composer.dock",
						id: "sravni-spend",
						order: 5,
						locale: NAMESPACE,
						inject: (sessionId) => ({
							t,
							remote,
							sessionId
						})
					},
					component: SessionCost
				},
				{
					slot: "sidebar.footer.action",
					options: {
						name: "sidebar.footer.action",
						id: "sravni-balance",
						locale: NAMESPACE,
						inject: () => ({
							t,
							remote
						})
					},
					component: BalanceChip
				}
			];
			for (const { slot, options, component } of placements) ctx.slots.inject(slot, () => ctx.slots.register(options, component));
		}
		exports.apply = apply;
		exports.inject = inject;
		exports.name = name;
		return module.exports;
	}
});
