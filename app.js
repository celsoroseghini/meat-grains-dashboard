const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const state = { metric: "revenue", meta: null, loadingToken: 0, lastData: null };
const filterIds = ["year", "month", "flow", "category", "group", "product", "country", "state", "transport", "port", "ncm"];
const multiFilterIds = ["month", "category", "group", "product", "country", "state", "transport", "port", "ncm"];
const multiFilterLabels = {month:"Month",category:"Category",group:"Group",product:"Product",country:"Country",state:"State",transport:"Transport mode",port:"Port group",ncm:"NCM"};
const $ = (id) => document.getElementById(id);

function compact(value, digits = 1) {
  if (value == null || !Number.isFinite(Number(value))) return "—";
  const n = Number(value), a = Math.abs(n);
  const units = [[1e12,"T"],[1e9,"B"],[1e6,"M"],[1e3,"K"]];
  for (const [size, suffix] of units) if (a >= size) return `${(n/size).toFixed(a >= size*100 ? 0 : digits)}${suffix}`;
  return n.toLocaleString("en-US", { maximumFractionDigits: digits });
}
function metricValue(value, metric = state.metric) {
  if (value == null) return "—";
  if (metric === "revenue") return `US$ ${compact(value)}`;
  if (metric === "volume") return `${compact(value)} t`;
  return `US$ ${Number(value).toLocaleString("en-US", {maximumFractionDigits: 0})}/t`;
}
function percentChange(current, previous) {
  if (current == null || previous == null || previous === 0) return null;
  return (current / previous - 1) * 100;
}
function signedPercent(value) {
  if (value == null || !Number.isFinite(Number(value))) return "n/a";
  return `${value >= 0 ? "+" : "-"}${Math.abs(value).toFixed(1)}%`;
}
function periodLabel(data) {
  const months=(data.months||[]).map(Number).sort((a,b)=>a-b);
  if(!months.length)return String(data.year);
  const explicitlySelected=Array.from($("month").selectedOptions).length>0;
  if(!explicitlySelected)return `Jan-${MONTHS[months.at(-1)-1]} ${data.year}`;
  if(months.length===1)return `${MONTHS[months[0]-1]} ${data.year}`;
  const contiguous=months.every((month,index)=>index===0||month===months[index-1]+1);
  const label=contiguous?`${MONTHS[months[0]-1]}-${MONTHS[months.at(-1)-1]}`:months.map(month=>MONTHS[month-1]).join(", ");
  return `${label} ${data.year}`;
}
function singleSelectedValue(id) {
  const values = Array.from($(id).selectedOptions).map(option => option.text.trim()).filter(Boolean);
  return values.length === 1 ? values[0] : null;
}
function setChange(id, current, previous, previousYear) {
  const el = $(id), change = percentChange(current, previous);
  el.className = "kpi-change";
  if (change == null) { el.textContent = `No comparable ${previousYear} value`; return; }
  el.textContent = `${change >= 0 ? "▲" : "▼"} ${Math.abs(change).toFixed(1)}% vs ${previousYear}`;
  el.classList.add(change >= 0 ? "positive" : "negative");
}
function populateSelect(id, values, allLabel = "All") {
  const select = $(id); select.innerHTML = "";
  if (allLabel) select.add(new Option(allLabel, ""));
  values.forEach(item => select.add(new Option(typeof item === "object" ? item.label : item, typeof item === "object" ? item.value : item)));
}
function updateMultiFilter(id) {
  const select=$(id), wrapper=document.querySelector(`[data-multi-filter="${id}"]`); if(!wrapper)return;
  const selected=Array.from(select.selectedOptions), label=selected.length===0?"All":selected.length===1?selected[0].text:`${selected.length} selected`;
  wrapper.querySelector(".multi-trigger-text").textContent=label;
  wrapper.querySelector(".multi-trigger").title=selected.length?selected.map(option=>option.text).join(", "):"All";
  wrapper.querySelectorAll(".multi-option").forEach(button=>{const active=selected.some(option=>option.value===button.dataset.value);button.classList.toggle("selected",active);button.setAttribute("aria-pressed",String(active));});
}
function buildMultiFilter(id) {
  const select=$(id), field=select.closest(".filter-field"), label=multiFilterLabels[id];
  const wrapper=document.createElement("div"); wrapper.className="multi-select"; wrapper.dataset.multiFilter=id;
  wrapper.innerHTML=`<button class="multi-trigger" type="button" aria-expanded="false" aria-label="${label} filter"><span class="multi-trigger-text">All</span><span class="multi-chevron">⌄</span></button><div class="multi-menu"><div class="multi-search-row"><input class="multi-search" type="search" placeholder="Filter ${label.toLowerCase()}..." aria-label="Filter ${label.toLowerCase()} options"><button class="multi-clear" type="button">Clear</button></div><div class="multi-options"></div></div>`;
  const optionsBox=wrapper.querySelector(".multi-options");
  Array.from(select.options).forEach(option=>{const button=document.createElement("button");button.type="button";button.className="multi-option";button.dataset.value=option.value;button.setAttribute("aria-pressed","false");button.innerHTML=`<span class="multi-check">✓</span><span>${escapeHtml(option.text)}</span>`;optionsBox.appendChild(button);});
  field.appendChild(wrapper);
  const trigger=wrapper.querySelector(".multi-trigger"), search=wrapper.querySelector(".multi-search");
  trigger.addEventListener("click",event=>{event.preventDefault();const opening=!wrapper.classList.contains("open");document.querySelectorAll(".multi-select.open").forEach(item=>item.classList.remove("open"));wrapper.classList.toggle("open",opening);trigger.setAttribute("aria-expanded",String(opening));if(opening)search.focus();});
  search.addEventListener("input",()=>{const term=search.value.trim().toLowerCase();wrapper.querySelectorAll(".multi-option").forEach(button=>button.hidden=!button.textContent.toLowerCase().includes(term));});
  wrapper.querySelector(".multi-clear").addEventListener("click",event=>{event.preventDefault();Array.from(select.options).forEach(option=>option.selected=false);updateMultiFilter(id);select.dispatchEvent(new Event("change",{bubbles:true}));});
  wrapper.querySelectorAll(".multi-option").forEach(button=>button.addEventListener("click",event=>{event.preventDefault();const option=Array.from(select.options).find(item=>item.value===button.dataset.value);option.selected=!option.selected;updateMultiFilter(id);select.dispatchEvent(new Event("change",{bubbles:true}));}));
  updateMultiFilter(id);
}
function params() {
  const query = new URLSearchParams({metric: state.metric});
  filterIds.forEach(id => {const element=$(id);if(element.multiple){Array.from(element.selectedOptions).forEach(option=>query.append(id,option.value));}else if(element.value){query.set(id,element.value);}});
  return query;
}

async function loadMeta() {
  const response = await fetch("/api/meta");
  if (!response.ok) throw new Error("Unable to load dashboard metadata");
  state.meta = await response.json();
  populateSelect("year", state.meta.years, null);
  populateSelect("month", MONTHS.map((label, i) => ({label, value: i + 1})), null);
  populateSelect("category", state.meta.options.categories, null);
  populateSelect("group", state.meta.options.groups, null);
  populateSelect("product", state.meta.options.products, null);
  populateSelect("country", state.meta.options.countries, null);
  populateSelect("state", state.meta.options.states, null);
  populateSelect("transport", state.meta.options.transports, null);
  populateSelect("port", state.meta.options.ports, null);
  populateSelect("ncm", state.meta.options.ncms, null);
  multiFilterIds.forEach(buildMultiFilter);
  $("year").value = String(state.meta.maxPeriod.year);
  $("flow").value = "Import";
  const generated = state.meta.generatedAt ? new Date(state.meta.generatedAt).toLocaleString("en-GB", {dateStyle:"medium", timeStyle:"short"}) : "unknown";
  $("dataStatus").textContent = `Updated ${generated}`;
}

async function updateDashboard() {
  const token = ++state.loadingToken, initialLoad = !state.lastData;
  if (initialLoad) $("loading").classList.add("visible");
  try {
    const response = await fetch(`/api/dashboard?${params()}`);
    if (!response.ok) throw new Error("Dashboard query failed");
    const data = await response.json();
    if (token !== state.loadingToken) return;
    render(data);
  } catch (error) {
    console.error(error); $("trendChart").innerHTML = `<div class="empty">${error.message}</div>`;
  } finally { if (token === state.loadingToken && initialLoad) $("loading").classList.remove("visible"); }
}

function render(data) {
  state.lastData = data;
  const flowLabel = $("flow").value === "Export" ? "exports" : "imports";
  $("periodTitle").textContent = `Brazil Meat & Grains Trade • ${flowLabel[0].toUpperCase()+flowLabel.slice(1)}: ${periodLabel(data)}`;
  $("legendCurrent").textContent = String(data.year); $("legendPrevious").textContent = String(data.previousYear);
  $("legendRange").textContent = data.rangeStartYear <= data.rangeEndYear ? `5-year range (${data.rangeStartYear}-${data.rangeEndYear})` : "5-year range";
  $("kpiRevenue").textContent = `US$ ${compact(data.current.revenue)}`;
  $("kpiVolume").textContent = `${compact(data.current.volume)} t`;
  $("kpiPrice").textContent = data.current.price == null ? "—" : `US$ ${Number(data.current.price).toLocaleString("en-US", {maximumFractionDigits:0})}/t`;
  $("kpiRecords").textContent = Number(data.current.records || 0).toLocaleString("en-US");
  setChange("changeRevenue",data.current.revenue,data.previous.revenue,data.previousYear);
  setChange("changeVolume",data.current.volume,data.previous.volume,data.previousYear);
  setChange("changePrice",data.current.price,data.previous.price,data.previousYear);
  setChange("changeRecords",data.current.records,data.previous.records,data.previousYear);
  const label = state.metric === "revenue" ? "Revenue" : state.metric === "volume" ? "Volume" : "Average price";
  $("trendTitle").textContent = `${label} by month`; $("metricColumn").textContent = label;
  const isExport=$("flow").value==="Export";
  $("countryRankingNote").textContent=isExport?"Destination countries for exports.":"Origin countries for imports.";
  $("countryRankingTitle").textContent=isExport?"Countries of destination":"Countries of origin";
  $("stateRankingEyebrow").textContent=isExport?"ORIGIN":"DESTINATION";
  $("stateRankingTitle").textContent="States";
  $("stateRankingNote").textContent=isExport?"State of origin declared in the export record.":"Destination state declared in Comex Stat; it may differ from the final delivery point.";
  $("portRankingTitle").textContent=isExport?"Ports of departure":"Ports of arrival";
  $("portRankingNote").textContent=isExport?"Grouped customs gateways used for export clearance.":"Grouped customs gateways used for import entry.";
  drawTrend(data.trend, data.year, data.previousYear, data.months, data.rangeStartYear, data.rangeEndYear);
  drawAnnual(data.annual || [], data.year, data.previousYear);
  renderRanking("rankCountries", data.rankings.countries); renderRanking("rankProducts", data.rankings.products);
  renderRanking("rankStates", data.rankings.states); renderRanking("rankPorts", data.rankings.ports);
  renderCategory(data.categorySplit,data.current); renderNcm(data.ncms);
  renderExecutiveBrief(data);
  renderFocusKpi(data);
}

function renderFocusKpi(data) {
  const label=$("focusKpiLabel"),value=$("focusKpiValue"),change=$("focusKpiChange"),isExport=$("flow").value==="Export";
  change.className="kpi-change";
  if(state.metric==="price"){
    const historical=data.historical?.price,delta=percentChange(data.current.price,historical);
    label.textContent="Historical price gap";
    value.textContent=delta==null?"—":`${delta>=0?"+":"-"}${Math.abs(delta).toFixed(1)}%`;
    change.textContent=historical==null?"No benchmark":`5-year avg: US$ ${Number(historical).toLocaleString("en-US",{maximumFractionDigits:0})}/t`;
    if(delta!=null)change.classList.add(delta>=0?"negative":"positive");
    return;
  }
  const concentration=(data.rankings?.countries||[]).slice(0,3).reduce((sum,item)=>sum+(item.share||0),0);
  const market=isExport?"destinations":"origins";
  label.textContent=`Top 3 ${market}`;
  value.textContent=`${concentration.toFixed(1)}%`;
  const level=concentration>=60?"High concentration":concentration>=40?"Moderate concentration":"Diversified market";
  change.textContent=level;
  if(concentration>=60)change.classList.add("negative");else if(concentration<40)change.classList.add("positive");
}

function renderExecutiveBrief(data) {
  const flow = $("flow").value, noun = flow === "Export" ? "exports" : "imports", market = flow === "Export" ? "destination" : "origin";
  const valueChange=percentChange(data.current.revenue,data.previous.revenue), volumeChange=percentChange(data.current.volume,data.previous.volume), priceChange=percentChange(data.current.price,data.previous.price);
  const lead=data.signals?.leader, concentration=data.signals?.concentration;
  const sentences=[];
  const product=singleSelectedValue("product"), group=singleSelectedValue("group"), category=singleSelectedValue("category");
  const subject=product?`Brazilian ${noun} of ${product}`:group?`Brazilian ${noun} in the ${group} group`:category?`Brazilian ${noun} in the ${category} category`:`Brazilian meat and grain ${noun}`;
  sentences.push(`${subject} reached US$ ${compact(data.current.revenue)} in ${periodLabel(data)}${valueChange==null?"":`, ${valueChange>=0?"up":"down"} ${Math.abs(valueChange).toFixed(1)}% versus ${data.previousYear}`}.`);
  if(volumeChange!=null&&priceChange!=null)sentences.push(`Volume ${volumeChange>=0?"increased":"fell"} ${Math.abs(volumeChange).toFixed(1)}%, while the average price ${priceChange>=0?"rose":"declined"} ${Math.abs(priceChange).toFixed(1)}%.`);
  if(lead&&lead.share!=null)sentences.push(`${lead.label} was the leading ${market} with ${lead.share.toFixed(1)}% of trade value${concentration==null?"":`; the top three represented ${concentration.toFixed(1)}%`}.`);
  $("executiveBrief").textContent=sentences.join(" ");
}

function renderSignals(data) {
  const signals=data.signals||{}, flow=$("flow").value;
  const set=(id,item,empty="No material change")=>{const main=$(id),detail=$(`${id}Detail`);if(!item){main.textContent="—";detail.textContent=empty;return;}main.textContent=item.label;detail.textContent=`${item.delta>=0?"+":"-"}US$ ${compact(Math.abs(item.delta))} vs ${data.previousYear}${item.yoy==null?"":` • ${signedPercent(item.yoy)}`}`;};
  set("signalGrowth",signals.growth,"No positive growth driver");
  set("signalDecline",signals.decline,"No material decline");
  $("signalNewLabel").textContent=flow==="Export"?"New destination":"New supplier";
  const newItem=signals.newMarket;$("signalNew").textContent=newItem?.label||"—";$("signalNewDetail").textContent=newItem?`US$ ${compact(newItem.value)} in ${data.year}`:"No new market in this selection";
  $("signalConcentration").textContent=signals.concentration==null?"—":`${signals.concentration.toFixed(1)}%`;
  $("signalConcentrationDetail").textContent=signals.concentrationLevel?`${signals.concentrationLevel} concentration risk`:"No concentration measure";
}

function drawTrend(rows, currentYear, previousYear, months, rangeStartYear, rangeEndYear) {
  const box = $("trendChart"), series=new Map();
  const selectedMonths=(months||[]).map(Number),monthIndex=new Map(selectedMonths.map((month,index)=>[month,index]));
  rows.forEach(row=>{if(!monthIndex.has(row.month))return;if(!series.has(row.year))series.set(row.year,Array(selectedMonths.length).fill(null));series.get(row.year)[monthIndex.get(row.month)]=row.value;});
  const current=series.get(currentYear)||Array(selectedMonths.length).fill(null), previous=series.get(previousYear)||Array(selectedMonths.length).fill(null);
  const historical=Array.from(series.entries()).filter(([year])=>year>=rangeStartYear&&year<=rangeEndYear).map(([,values])=>values);
  const rangeMin=Array.from({length:selectedMonths.length},(_,i)=>{const values=historical.map(values=>values[i]).filter(value=>value!=null);return values.length?Math.min(...values):null;});
  const rangeMax=Array.from({length:selectedMonths.length},(_,i)=>{const values=historical.map(values=>values[i]).filter(value=>value!=null);return values.length?Math.max(...values):null;});
  const values = rows.map(row=>row.value).filter(v => v != null), max = Math.max(...values,1);
  const W=820,H=270,L=62,R=16,T=14,B=36, pw=W-L-R, ph=H-T-B;
  const x=i => L + (selectedMonths.length===1 ? pw/2 : i*pw/(selectedMonths.length-1)), y=v => T + ph - (v||0)*ph/max;
  const path = arr => {
    const segments=[]; let segment=[];
    arr.forEach((value,index)=>{if(value==null){if(segment.length)segments.push(segment);segment=[];}else segment.push([x(index),y(value)]);});
    if(segment.length)segments.push(segment);
    return segments.map(points=>{let d=`M${points[0][0].toFixed(1)},${points[0][1].toFixed(1)}`;for(let i=1;i<points.length;i++){const previousPoint=points[i-1],point=points[i],middle=(previousPoint[0]+point[0])/2;d+=` C${middle.toFixed(1)},${previousPoint[1].toFixed(1)} ${middle.toFixed(1)},${point[1].toFixed(1)} ${point[0].toFixed(1)},${point[1].toFixed(1)}`;}return d;}).join(" ");
  };
  const rangePoints=rangeMin.map((low,i)=>low==null||rangeMax[i]==null?null:{i,low,high:rangeMax[i]}).filter(Boolean);
  const rangePath=rangePoints.length?`M${rangePoints.map(point=>`${x(point.i).toFixed(1)},${y(point.high).toFixed(1)}`).join(" L")} L${rangePoints.slice().reverse().map(point=>`${x(point.i).toFixed(1)},${y(point.low).toFixed(1)}`).join(" L")} Z`:"";
  let svg=`<svg viewBox="0 0 ${W} ${H}" aria-hidden="true">`;
  for(let i=0;i<=4;i++){const yy=T+ph*i/4,val=max*(1-i/4);svg+=`<line class="grid-line" x1="${L}" y1="${yy}" x2="${W-R}" y2="${yy}"/><text class="axis-label" x="${L-9}" y="${yy+3}" text-anchor="end">${compact(val)}</text>`;}
  for(let i=0;i<selectedMonths.length;i++)svg+=`<text class="axis-label" x="${x(i)}" y="${H-12}" text-anchor="middle">${MONTHS[selectedMonths[i]-1]}</text>`;
  svg+=`<path class="range-band" d="${rangePath}"><title>Monthly minimum and maximum from ${rangeStartYear} to ${rangeEndYear}</title></path><path class="line-previous" d="${path(previous)}"/><path class="line-current" d="${path(current)}"/>`;
  current.forEach((v,i)=>{if(v!=null)svg+=`<circle class="point-current" cx="${x(i)}" cy="${y(v)}" r="3.5"><title>${MONTHS[selectedMonths[i]-1]} ${currentYear}: ${metricValue(v)}</title></circle>`;});
  svg+="</svg>"; box.innerHTML=svg;
}
function drawAnnual(rows, currentYear, previousYear) {
  const box=$("annualChart");
  if(!rows.length){box.innerHTML='<div class="empty">No annual data for this selection</div>';return;}
  const titles={revenue:"FOB revenue by year",volume:"Volume by year",price:"Average price by year"};
  $("annualTitle").textContent=titles[state.metric];
  const values=rows.map(row=>Number(row.value)||0),max=Math.max(...values,1);
  const W=1100,H=245,L=70,R=18,T=28,B=42,pw=W-L-R,ph=H-T-B;
  const slot=pw/rows.length,barWidth=Math.min(58,slot*.62),y=value=>T+ph-(value||0)*ph/max;
  let svg=`<svg viewBox="0 0 ${W} ${H}" aria-hidden="true">`;
  for(let i=0;i<=4;i++){const yy=T+ph*i/4,val=max*(1-i/4);svg+=`<line class="grid-line" x1="${L}" y1="${yy}" x2="${W-R}" y2="${yy}"/><text class="axis-label" x="${L-9}" y="${yy+4}" text-anchor="end">${compact(val)}</text>`;}
  rows.forEach((row,index)=>{const cx=L+slot*(index+.5),top=y(row.value),height=Math.max(1,T+ph-top),classes=["annual-bar",row.year===currentYear?"selected":"",row.year===previousYear?"previous":""].filter(Boolean).join(" ");svg+=`<rect class="${classes}" x="${(cx-barWidth/2).toFixed(1)}" y="${top.toFixed(1)}" width="${barWidth.toFixed(1)}" height="${height.toFixed(1)}" rx="4"><title>${row.year}: ${metricValue(row.value)}</title></rect><text class="axis-label" x="${cx.toFixed(1)}" y="${H-14}" text-anchor="middle">${row.year}</text><text class="annual-value" x="${cx.toFixed(1)}" y="${Math.max(14,top-7).toFixed(1)}" text-anchor="middle">${compact(row.value)}</text>`;});
  svg+="</svg>";box.innerHTML=svg;
}
function renderRanking(id, rows) {
  const box=$(id); if(!rows.length){box.innerHTML='<div class="empty">No data for this selection</div>';return;}
  const max=Math.max(...rows.map(r=>r.value||0),1);
  box.innerHTML=rows.map(r=>{const share=r.share==null?"":`<span class="rank-share">${r.share.toFixed(1)}% share</span>`,yoy=r.yoy==null?`<span class="rank-yoy rank-yoy-empty" aria-hidden="true">&nbsp;</span>`:`<span class="rank-yoy ${r.yoy>=0?"positive":"negative"}">${signedPercent(r.yoy)} YoY</span>`;return `<div class="rank-row" title="${escapeHtml(r.label)}"><span class="rank-label">${escapeHtml(r.label)}</span><span class="rank-value">${metricValue(r.value)}</span>${share}${yoy}<div class="rank-track"><div class="rank-bar" style="width:${Math.max(1,(r.value||0)/max*100)}%"></div></div></div>`;}).join("");
}
function renderCategory(rows,current) {
  const total=rows.reduce((s,r)=>s+(r.value||0),0),palette=["#0b7c78","#d39b43","#2a6f97","#8b4f9f","#198754","#c45b5b","#62727d","#70b894"]; let acc=0, stops=[];
  rows.forEach((r,index)=>{const start=acc,totalPct=total?(r.value/total*100):0;acc+=totalPct;stops.push(`${palette[index%palette.length]} ${start}% ${acc}%`);});
  const titles={revenue:"FOB revenue by category",volume:"Volume by category",price:"Average price by category"};
  $("categoryTitle").textContent=titles[state.metric];
  $("flowDonut").style.background=`conic-gradient(${stops.join(",") || "#e8eff0 0 100%"})`; $("donutTotal").textContent=metricValue(current[state.metric]);
  $("flowLegend").innerHTML=rows.map((r,index)=>{const detail=state.metric==="price"?metricValue(r.value):`${total?((r.value/total)*100).toFixed(1):0}% • ${metricValue(r.value)}`;return `<div class="flow-row"><i class="flow-dot" style="background:${palette[index%palette.length]}"></i><span>${escapeHtml(r.label)}</span><strong>${detail}</strong></div>`;}).join("");
}
function renderNcm(rows) { $("ncmTable").innerHTML=rows.length?rows.map(r=>`<tr><td><strong>${r.code}</strong></td><td>${escapeHtml(r.product)}</td><td>${escapeHtml(r.description)}</td><td><strong>${metricValue(r.value)}</strong></td></tr>`).join(""):'<tr><td colspan="4" class="empty">No data for this selection</td></tr>'; }
function escapeHtml(value="") { return String(value).replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"})[c]); }

function csvCell(value) { const text=String(value??""); return /[",\n]/.test(text)?`"${text.replace(/"/g,'""')}"`:text; }
function exportExcel() {
  const data=state.lastData;if(!data)return;
  const rows=[["Brazil Meat & Grains Trade"],["Period",periodLabel(data)],["Flow",$("flow").value],["Metric",state.metric],["Executive Brief",$("executiveBrief").textContent],[],["KPI","Current","Previous","YoY"],
    ["FOB revenue",data.current.revenue,data.previous.revenue,percentChange(data.current.revenue,data.previous.revenue)],
    ["Volume (t)",data.current.volume,data.previous.volume,percentChange(data.current.volume,data.previous.volume)],
    ["Average price (US$/t)",data.current.price,data.previous.price,percentChange(data.current.price,data.previous.price)],
    ["Trade records",data.current.records,data.previous.records,percentChange(data.current.records,data.previous.records)]];
  for(const [title,items] of Object.entries(data.rankings)){rows.push([], [title.toUpperCase()], ["Rank","Name","Value","Share %","YoY %"]);items.forEach((item,index)=>rows.push([index+1,item.label,item.value,item.share,item.yoy]));}
  rows.push([], ["TOP NCM CODES"], ["NCM","Product","Description","Value"]);data.ncms.forEach(item=>rows.push([item.code,item.product,item.description,item.value]));
  const csv="\ufeff"+rows.map(row=>row.map(csvCell).join(",")).join("\r\n"), blob=new Blob([csv],{type:"text/csv;charset=utf-8"}),url=URL.createObjectURL(blob),link=document.createElement("a");
  link.href=url;link.download=`brazil-meat-grains-${$("flow").value.toLowerCase()}-${data.year}.csv`;document.body.appendChild(link);link.click();link.remove();URL.revokeObjectURL(url);
}

function wireEvents() {
  let timer; filterIds.forEach(id=>$(id).addEventListener("change",()=>{clearTimeout(timer);timer=setTimeout(updateDashboard,120);}));
  document.querySelectorAll("[data-metric]").forEach(button=>button.addEventListener("click",()=>{document.querySelectorAll("[data-metric]").forEach(b=>b.classList.remove("active"));button.classList.add("active");state.metric=button.dataset.metric;document.documentElement.dataset.activeMetric=state.metric;updateDashboard();}));
  document.querySelectorAll("[data-flow]").forEach(button=>button.addEventListener("click",()=>{document.querySelectorAll("[data-flow]").forEach(b=>b.classList.remove("active"));button.classList.add("active");$("flow").value=button.dataset.flow;updateDashboard();}));
  document.querySelectorAll("[data-tab]").forEach(button=>button.addEventListener("click",()=>{const tab=button.dataset.tab;document.querySelectorAll("[data-tab]").forEach(item=>{const active=item===button;item.classList.toggle("active",active);item.setAttribute("aria-selected",String(active));});document.querySelectorAll("[data-tab-panel]").forEach(panel=>{const active=panel.dataset.tabPanel===tab;panel.classList.toggle("active",active);panel.hidden=!active;});}));
  $("exportPdf").addEventListener("click",()=>window.print());
  $("exportExcel").addEventListener("click",exportExcel);
  $("resetFilters").addEventListener("click",()=>{filterIds.forEach(id=>{const element=$(id);if(element.multiple)Array.from(element.options).forEach(option=>option.selected=false);else element.value="";});multiFilterIds.forEach(updateMultiFilter);$("year").value=String(state.meta.maxPeriod.year);$("flow").value="Import";document.querySelectorAll("[data-flow]").forEach(b=>b.classList.toggle("active",b.dataset.flow==="Import"));updateDashboard();});
  $("menuButton").addEventListener("click",()=>$("sidebar").classList.toggle("open"));
  document.addEventListener("click",e=>{document.querySelectorAll(".multi-select.open").forEach(wrapper=>{if(!wrapper.contains(e.target)){wrapper.classList.remove("open");wrapper.querySelector(".multi-trigger").setAttribute("aria-expanded","false");}});if(innerWidth<=820 && $("sidebar").classList.contains("open") && !$("sidebar").contains(e.target) && e.target!==$("menuButton"))$("sidebar").classList.remove("open");});
}

function showDirectFileWarning() {
  $("loading").classList.remove("visible");
  $("dataStatus").textContent = "Abra pelo arquivo Iniciar Dashboard.bat";
  const warning = document.createElement("div");
  warning.className = "launch-warning";
  warning.innerHTML = `<div><strong>O dashboard precisa do servidor local</strong><p>Feche esta aba e execute <b>Iniciar Dashboard.bat</b>. Não abra o index.html diretamente.</p></div>`;
  document.body.appendChild(warning);
}

if (location.protocol === "file:") {
  showDirectFileWarning();
} else {
  (async()=>{try{await loadMeta();wireEvents();await updateDashboard();}catch(error){console.error(error);$("loading").classList.remove("visible");$("dataStatus").textContent=error.message;}})();
}
