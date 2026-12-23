// Оформление элементов плагина. Цвета, шрифты и скругления — из переменных темы
// harness (--dsw-*), поэтому интерфейс родной в светлой и тёмной теме.
const ACCENT = '#2d67f6'

const SHEET = `
.sr-page{display:grid;gap:18px;width:100%;max-width:100%;box-sizing:border-box;overflow-x:hidden;padding-bottom:28px;font:var(--dsw-font-s-14);color:var(--dsw-alias-label-primary)}
.sr-head{display:grid;grid-template-columns:auto 1fr;column-gap:12px;align-items:center;color:var(--dsw-alias-label-primary)}
.sr-head h2{margin:0;font:var(--dsw-font-l-20)}
.sr-head p{margin:0;grid-column:2;color:var(--dsw-alias-label-secondary)}
.sr-panel{display:grid;gap:12px;padding:16px;border-radius:var(--dsw-radius-md);border:1px solid var(--dsw-alias-settings-card-stroke);background:var(--dsw-alias-settings-card-fill)}
.sr-panel>h3{margin:0;font:var(--dsw-font-s-strong-14)}
.sr-panel-collapsible>h3{margin:0}
.sr-panel-toggle{all:unset;display:inline-flex;align-items:center;gap:6px;cursor:pointer;font:var(--dsw-font-s-strong-14);color:var(--dsw-alias-label-primary);max-width:100%}
.sr-panel-toggle:focus-visible{outline:2px solid ${ACCENT};outline-offset:2px;border-radius:4px}
.sr-panel-caret{font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-tertiary)}
.sr-panel-closed{padding-bottom:10px}
.sr-note{margin:0;font:var(--dsw-font-xs-13);color:var(--dsw-alias-label-secondary)}
.sr-faint{font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-tertiary)}
.sr-alert{margin:0;font:var(--dsw-font-xs-13);color:var(--dsw-alias-state-error-primary)}
.sr-caution{margin:0;font:var(--dsw-font-xs-13);color:var(--dsw-alias-state-warn-label)}
.sr-ok{margin:0;font:var(--dsw-font-xs-13);color:var(--dsw-alias-state-success-primary)}
.sr-line{display:flex;flex-wrap:wrap;align-items:center;gap:8px;min-width:0;max-width:100%}
.sr-line>*{min-width:0;max-width:100%}
.sr-line>.sr-fill{flex:1 1 160px;min-width:0}
.sr-check-group{display:inline-flex;flex-wrap:wrap;gap:10px}
.sr-check-label{display:inline-flex;align-items:center;gap:4px;font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-secondary);cursor:pointer}
.sr-check-label>input{width:14px;height:14px;margin:0;accent-color:${ACCENT}}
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
.sr-ping-results{display:grid;gap:4px;min-width:0;max-width:100%;font:var(--dsw-font-xxs-12)}
.sr-ping-line{display:flex;flex-wrap:wrap;gap:4px;min-width:0}
.sr-ping-line>span:last-child{word-break:break-word}
.sr-ping-details{margin-top:2px}
.sr-ping-details>summary{cursor:pointer;user-select:none}
.sr-ping-list{margin:4px 0 0;padding-left:16px;display:grid;gap:2px}
label.sr-row{cursor:pointer}
label.sr-row.sr-model{grid-template-columns:auto minmax(0,1fr);align-items:start}
.sr-model-body{display:grid;gap:4px;min-width:0}
.sr-tags{display:flex;flex-wrap:wrap;gap:4px}
.sr-tag{display:inline-flex;align-items:center;height:18px;padding:0 6px;border-radius:9px;font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-2)}
.sr-tag.sr-tag-warn{color:var(--dsw-alias-state-warn-label)}
.sr-tag.sr-tag-google{color:var(--dsw-alias-label-secondary);background:color-mix(in srgb,var(--dsw-alias-label-secondary) 10%,transparent)}
.sr-cap{display:inline-flex;align-items:center;gap:3px;margin-left:6px}
/* Ширина поповера: 25rem (400px) вместо прежних 15.5rem (248px). На 248px
   строки стоп-крана резались «…» — «Остановлено: основной провайдер не
   ответил» и «факт: BytePlus · выбрано: relace/priority» требуют 284 и 345px.
   Потолок calc(100vw - 24px) оставлен: на узком окне панель сжимается. */
.sr-cost{position:relative;display:inline-flex;--sr-sheet-w:min(25rem,calc(100vw - 24px))}
.sr-cost>button{all:unset;display:inline-flex;align-items:center;gap:5px;height:24px;padding:0 9px;border-radius:12px;cursor:pointer;white-space:nowrap;font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l2)}
.sr-cost>button:hover,.sr-cost>button[aria-expanded=true]{color:var(--dsw-alias-label-primary);border-color:${ACCENT}}
.sr-cost.sr-warn>button{color:var(--dsw-alias-state-warn-label)}
/* Стоп-кран в плашке расхода: значок и слово прямо на кнопке, чтобы остановка
   расхода была видна без раскрытия поповера. */
.sr-cost>button>.sr-stop{margin-left:2px;padding:0 4px;border-radius:6px;font:var(--dsw-font-xxs-12);color:var(--dsw-alias-state-error-primary);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 12%,transparent)}
/* Поповер расхода: ширина зафиксирована, чтобы появление условных строк
   (ход, смена провайдера, предупреждение о тарифе) не меняло ни размер
   панели, ни место колонки цифр. Раньше здесь были width:320px и
   max-width:calc(100vw - 24px) без min-width: панель — absolute внутри
   inline-flex-обёртки, поэтому длинная строка предупреждения или длинное
   имя модели растягивали её до max-width, а высота окна (авто) — тянулась
   за содержимым. Теперь ширина одна и та же: min-width = width.
   Любая строка внутри не может расширить панель (min-width:0 + ellipsis). */
.sr-sheet{position:absolute;z-index:60;right:0;left:auto;bottom:calc(100% + 8px);width:var(--sr-sheet-w);min-width:var(--sr-sheet-w);max-width:var(--sr-sheet-w);box-sizing:border-box;display:grid;gap:7px;padding:11px 12px;border-radius:var(--dsw-radius-md);font:var(--dsw-font-xs-13);color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l3);box-shadow:0 12px 32px rgba(0,0,0,.18)}
.sr-sheet>*{min-width:0;max-width:100%;box-sizing:border-box}
.sr-sheet dl{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,max-content);column-gap:10px;row-gap:2px;margin:0;font-variant-numeric:tabular-nums;min-width:0}
.sr-sheet dt{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-secondary);line-height:1.5}
.sr-sheet dd{margin:0;text-align:right;font-weight:500;font-variant-numeric:tabular-nums;white-space:nowrap;line-height:1.5;min-width:0;overflow-wrap:anywhere}
/* Длинное значение (список провайдеров, «A ← B», цепочка контекста) в узкой
   панели не помещается: разрешаем перенос вместо распирания сетки. Именно это
   ломало вёрстку при остановке — колонка значений была auto и выдавливала
   подписи в ноль. */
.sr-sheet dd.sr-wide{white-space:normal;overflow-wrap:anywhere}
.sr-sheet dt.sr-sheet-title{grid-column:1 / -1;margin-top:6px;padding-top:6px;border-top:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-primary);font-weight:600}
.sr-sheet dt.sr-sheet-title:first-child{margin-top:0;padding-top:0;border-top:0}
.sr-sheet dd.sr-money{font-weight:600}
.sr-sheet dd.sr-good{color:var(--dsw-alias-state-success-primary)}
.sr-sheet dd.sr-warn{color:var(--dsw-alias-state-warn-label)}
/* Промах кэша: цена следующего шага в оранжевом — его прочитают по полной. */
.sr-sheet dd.sr-miss{color:var(--dsw-alias-state-warn-label);font-weight:600}
.sr-sheet .sr-line,.sr-sheet .sr-bar{grid-column:1 / -1;min-width:0}
/* Кнопка «Продолжить»: одна на весь блок остановки, поэтому занимает строку
   целиком и не даёт колонке значений распирать сетку. */
.sr-guard-act{grid-column:1 / -1;margin:0;text-align:right;min-width:0}
.sr-guard-go{all:unset;display:inline-flex;align-items:center;gap:6px;padding:5px 14px;border-radius:8px;cursor:pointer;font:var(--dsw-font-xs-13);font-weight:600;color:var(--dsw-alias-label-primary);background:color-mix(in srgb,${ACCENT} 14%,transparent);border:1px solid color-mix(in srgb,${ACCENT} 45%,transparent)}
.sr-guard-go:hover{background:color-mix(in srgb,${ACCENT} 22%,transparent);border-color:${ACCENT}}
.sr-guard-go:focus-visible{outline:2px solid ${ACCENT};outline-offset:2px}
/* Сброс показаний калькулятора: та же сетка, что кнопка «Продолжить», но нейтральнее. */
.sr-reset-go{all:unset;display:inline-flex;align-items:center;gap:6px;padding:5px 14px;border-radius:8px;cursor:pointer;font:var(--dsw-font-xs-13);font-weight:600;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l3)}
.sr-reset-go:hover{color:var(--dsw-alias-label-primary);border-color:${ACCENT}}
.sr-reset-go:focus-visible{outline:2px solid ${ACCENT};outline-offset:2px}
.sr-guard-note{grid-column:1 / -1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;line-height:1.4}
/* Индикатор роста контекста: полоса заполнения, оранжевой становится только
   когда следующий шаг дорог (промах кэша или > 1 ₽), не из-за размера истории. */
.sr-bar{display:flex;align-items:center;gap:6px;min-width:0}
.sr-bar-track{position:relative;flex:1 1 auto;height:4px;min-width:0;border-radius:2px;background:var(--dsw-alias-bg-layer-2);overflow:hidden}
.sr-bar-track>i{position:absolute;top:0;bottom:0;left:0;border-radius:2px;background:var(--dsw-alias-label-tertiary);opacity:.7}
.sr-bar.sr-hot .sr-bar-track>i{background:var(--dsw-alias-state-warn-label);opacity:1}
.sr-bar>span{flex:none;white-space:nowrap;font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-tertiary)}
.sr-bar.sr-hot>span{color:var(--dsw-alias-state-warn-label)}
.sr-inline{display:flex;align-items:baseline;gap:4px;min-width:0}
.sr-inline>.sr-muted{flex:none;color:var(--dsw-alias-label-tertiary)}
.sr-inline>.sr-grow{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
/* Подсказка «?»: раскрывается строкой внутри поповера — вне его не уместится. */
.sr-help{all:unset;display:inline-flex;align-items:center;justify-content:center;flex:none;width:15px;height:15px;border-radius:8px;cursor:pointer;font:var(--dsw-font-xxs-12);line-height:1;color:var(--dsw-alias-label-tertiary);background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l2)}
.sr-help:hover,.sr-help[aria-expanded=true]{color:var(--dsw-alias-label-primary);border-color:${ACCENT}}
.sr-help-body{grid-column:1 / -1;font:var(--dsw-font-xxs-12);line-height:1.45;color:var(--dsw-alias-label-tertiary)}
.sr-sheet-foot{display:flex;align-items:center;gap:6px;min-width:0;padding-top:6px;border-top:1px solid var(--dsw-alias-border-l2)}
.sr-sheet-foot>.sr-grow{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-tertiary)}
.sr-spark{display:flex;align-items:flex-end;gap:2px;height:16px;color:var(--dsw-alias-label-primary);opacity:.75}
.sr-spark i{flex:1;min-width:3px;max-width:10px;background:currentColor;border-radius:1px;opacity:.55}
.sr-spark i:last-child{opacity:1}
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
/* Починка сессий: список сессий и карточки. */
.sr-sessions{display:grid;gap:10px}
.sr-sessions-bar{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.sr-sessions-list{display:grid;gap:8px}
.sr-session{display:grid;gap:8px;padding:12px;border-radius:var(--dsw-radius-sm,6px);border:1px solid var(--dsw-alias-settings-card-stroke);background:color-mix(in srgb, var(--dsw-alias-settings-card-fill) 82%, transparent)}
.sr-session-damaged{border-color:var(--dsw-alias-state-error-primary)}
.sr-session-head{display:flex;flex-wrap:wrap;align-items:center;gap:8px;justify-content:space-between}
.sr-session-id{font:var(--dsw-font-xxs-12);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;word-break:break-all;user-select:all}
.sr-session-meta{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:4px 14px;min-width:0}
.sr-session-meta>div{min-width:0;word-break:break-word}
.sr-session-label{font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-tertiary)}
.sr-session-actions{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.sr-session-badge{display:inline-flex;align-items:center;height:22px;padding:0 8px;border-radius:11px;font:var(--dsw-font-xxs-12)}
.sr-session-badge-ok{color:var(--dsw-alias-state-success-primary);border:1px solid var(--dsw-alias-state-success-primary)}
.sr-session-badge-damaged{color:var(--dsw-alias-state-error-primary);border:1px solid var(--dsw-alias-state-error-primary)}
.sr-session-badge-unreadable{color:var(--dsw-alias-state-warn-label);border:1px solid var(--dsw-alias-state-warn-label)}
.sr-session-badge-active{color:var(--dsw-alias-label-secondary);border:1px solid var(--dsw-alias-label-secondary)}
`

/** Подключить стили. Атрибуты data-plugin* — соглашение harness: по ним он снимает стили выгруженного плагина. */
export function mountStyles(owner: string): () => void {
  const element = document.createElement('style')
  element.dataset['plugin'] = owner
  element.dataset['pluginCss'] = `${owner}/styles`
  element.textContent = SHEET
  document.head.append(element)
  return () => { element.remove() }
}
