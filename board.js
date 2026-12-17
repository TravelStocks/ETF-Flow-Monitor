'use strict';
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const icon = key => '<svg class="icon" aria-hidden="true"><use href="#i-'+key+'"/></svg>';
const esc = v => String(v).replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const total = (list,k) => list.reduce((n,e)=>n+e[k],0);
const pct = (v,base,d=1) => base ? (v/base*100).toFixed(d)+'%' : '—';
const amount = a => a===null?'—':a>=1e8?(a/1e8).toFixed(2)+'亿':a>=10000?(a/1e4).toFixed(2)+'万':a.toFixed(0)+'元';
const volume = v => v>=1e4? Number((v/1e4).toFixed(2))+'万手':Number(v.toFixed(1))+'手';
const format = (v, key=metric) => key==='amount'?amount(v):volume(v);
const sideLabel = () => side===1?'买入':'卖出';
const bar = (val,m) => '<span class="bar"><i style="width:'+(m?val/m*100:0)+'%"></i></span>';
const by = (rows, k) => {
  const groups=new Map();
  for(const e of rows){if(!groups.has(e[k])) groups.set(e[k],[]);groups.get(e[k]).push(e)}
  return groups;
};
let data, live, funds=new Map(), events=[], all, byTime=[], byIndex=[], shown=[], side=1, mode='live';
let metric='amount', group='code', sortBy='amount', descending=true;
let hidden=new Set(), toastId, plotInfo, selectedMinute, version='';
const summaries = (list, key) => [...by(list,key)].map(([label,rows])=>({...aggregate(rows),label}));
function aggregate(rows){
  const buys=rows.filter(r=>r.clue===1), sells=rows.filter(r=>r.clue===-1);
  return {rows,amount:total(rows,'amount'),volume:total(rows,'volume'),excess:total(rows,'excess'),base:total(rows,'base'),
    buy:total(buys,'amount'),sell:total(sells,'amount'),buys:buys.length,sells:sells.length,
    count:rows.length,ratio:rows.reduce((m,r)=>Math.max(m,r.ratio),0),last:rows.at(-1)?.time||'',
    size:new Set(rows.map(r=>r.code)).size, times:new Set(rows.map(r=>r.time)).size};
}
function show(snapshot){
  data=snapshot;
  funds=new Map(data.funds.map(f=>[f.code,f]));
  events=data.events.map(r=>({...r,index:funds.get(r.code).index,excess:r.volume-r.base,ratio:r.volume/r.base}));
  all=aggregate(events);
  byTime=summaries(events,'time');
  byIndex=summaries(events,'index').sort((a,b)=>b.amount-a.amount);
  renderStats(); renderStatus(); draw(); ranking(); table();
}
function renderStats(){
  const prev=data.previous;
  const comparison = key=>{
    const delta=prev[key]?(all[key]/prev[key]-1)*100:null;
    const help='前日用此前 '+prev.samples+' 个交易日同分钟的中位数计算。';
    return '<span title="'+help+'">较 '+prev.date.slice(5)+' 同期'+(prev.samples<4?'*':'')+
      '<b class="'+(delta>0?'pos':delta<0?'neg':'')+'">'+(delta===null?'—':(delta>0?'+':'')+delta.toFixed(2)+'%')+'</b></span>';
  };
  const kpi=(label,v,sub,action,title)=>'<button class="kpi" data-action="'+action+'" title="'+title+'"><span class="kpi-label">'+label+
    '</span><span class="kpi-val">'+v+'</span><span class="kpi-note">'+sub+'</span></button>';
  const val=side===1?all.buy:all.sell, count=side===1?all.buys:all.sells;
  $('#overview').innerHTML=
    kpi('异动成交额',amount(all.amount),comparison('amount'),'method','查看数据与计算规则')+
    kpi('异动成交量',volume(all.volume),comparison('volume'),'volume','查看成交量走势')+
    kpi('超基准量',volume(all.excess),'同期基准 '+volume(all.base),'excess','查看超基准量走势')+
    kpi(sideLabel()+'线索成交额 '+icon('swap'),amount(val),count+' 根 · 占异动 '+pct(val,all.amount),'switch','点击切换至'+(side===1?'卖出':'买入')+'线索，明细同步切换')+
    kpi('触发异动的 ETF',all.size+' <small>/ '+funds.size+' 只</small>',all.count+' 根 · '+all.times+' 个时刻','pool','查看监测范围和数据状态');
  $('#portion').textContent='占区间成交额 '+pct(all.amount,total(data.funds,'turnover'),2);
}
function renderStatus(){
  const replay=mode!=='live';
  $('#mode').textContent=replay?'返回实时':'历史回看';
  $('#refresh').hidden=replay;
  $('#refresh').classList.toggle('busy',!!live?.busy);
  const good = data?.funds.filter(f=>f.turnover!==null).length||0;
  let note='';
  if(replay) note='历史回看';
  else if(live?.error) note=data?'上次快照':'同步失败';
  else if(live?.busy) note='正在同步';
  else if(data){
    const today=live.now.slice(0,10), clock=live.now.slice(11,16);
    const running=live.phase==='交易时段'||live.phase==='收盘核对';
    if(data.date!==today) note='最近交易日';
    else if(data.until==='15:00')note='已收盘';
    else if(live.phase==='午间休市')note='午间休市';
    else if(running)note='分钟监测中';
    else note='最近快照';
    const minutes=t=>Number(t.slice(0,2))*60+Number(t.slice(3));
    const lag=minutes(clock)-minutes(data.until)-(clock>='13:00'&&data.until<='11:30'?90:0);
    if(running && (today!==data.date||lag>3))note='行情待更新';
  }
  if(data){
    $('#stamp').textContent=data.date+' · 截至 '+data.until+' · '+byTime.filter(t=>t.size>1).length+' 个同步时段 · '+note;
    const sources=[...new Set(data.funds.filter(f=>f.turnover!==null).map(f=>f.status))].join('、');
    $('#footTime').textContent=sources+' · '+good+' / '+data.funds.length+' 只'+(data.checked?' · 核对于 '+data.checked.slice(0,19).replace('T',' '):' · 分时汇总');
  }else $('#stamp').textContent=note+' '+(live?.done||0)+' / '+(live?.total||64);
  const warnings=[];
  if(!replay){
    if(live?.error)warnings.push(live.error);
    else if(note==='行情待更新')warnings.push('尚未收到最新分钟行情，以下数据截至 '+data.date+' '+data.until+'。');
    if(!data&&!live?.error)warnings.push('正在读取五日分时，已核对 '+(live?.done||0)+' / '+(live?.total||64)+' 只 ETF');
  }
  if(data&&good<data.funds.length)warnings.push('本次只覆盖 '+good+' / '+data.funds.length+' 只。未返回或滞后的标的已排除。');
  if(live?.storage===false)warnings.push('本浏览器未能保存历史，不影响查看当前行情。');
  $('#notice').hidden=!warnings.length;
  $('#notice').innerHTML=warnings.map(esc).join(' ')+(!replay&&(good<data?.funds.length||live?.error)?'<button id="retry">重新同步</button>':'');
}
function ranking(){
  $('#sum').textContent=amount(all.amount);
  $('#ranking').innerHTML=byIndex.slice(0,5).map((r,i)=>'<button class="rank-row" data-idx="'+i+'"><span class="num">'+(i+1)+
    '</span><b>'+esc(r.label)+'</b><strong>'+amount(r.amount)+'</strong><small>'+pct(r.amount,all.amount)+'</small>'+bar(r.amount,all.amount)+'</button>').join('')||'<div class="empty">暂无指数异动</div>';
}
const sideKey=()=>side===1?'buy':'sell';
const labels=()=>({amount:'异动成交额',volume:'异动成交量',excess:'超基准量',[sideKey()]:sideLabel()+'线索额',count:'量柱数',ratio:'最高倍量',last:group==='time'?'覆盖 ETF':'最近异动'});
const groupTitle=()=>({code:'基金名称',time:'异动时刻',index:'指数名称'})[group];
function subline(r){
  return group==='code'?r.label+' · '+funds.get(r.label).index:group==='time'?r.size+' 只 ETF · '+new Set(r.rows.map(x=>x.index)).size+' 个指数':r.size+' 只 ETF · '+r.times+' 个时刻';
}
const rowName = r=>group==='code'?funds.get(r.label).name:r.label;
function table(){
  shown=summaries(events,group);
  const key=sortBy==='last'&&group==='time'?'size':sortBy;
  const dir=descending?-1:1;
  shown.sort((a,b)=>dir*(typeof a[key]==='string'?a[key].localeCompare(b[key]):a[key]-b[key])||b.amount-a.amount);
  const names=labels();
  $('#sort').innerHTML=Object.entries(names).map(([k,v])=>'<option value="'+k+'">'+v+'</option>').join('');
  $('#sort').value=sortBy;
  $('#sortText').textContent=names[sortBy]+(descending?'':' ↑');
  const header=(k,n)=>'<th scope="col" '+(sortBy===k?'aria-sort="'+(descending?'descending':'ascending')+'"':'')+'><button data-sort="'+k+'">'+n+'</button></th>';
  $('#summary thead').innerHTML='<tr><th scope="col">'+groupTitle()+'</th>'+header('amount',names.amount)+'<th scope="col">金额占比</th>'+
    Object.entries(names).slice(1).map(([k,v])=>header(k,v)).join('')+'<th aria-label="明细"></th></tr>';
  $('#summary tbody').innerHTML=shown.map((r,i)=>'<tr class="clickable" data-row="'+i+'"><td><button>'+esc(rowName(r))+'</button><small>'+esc(subline(r))+'</small></td><td><strong>'+amount(r.amount)+'</strong></td>'+
    '<td><div class="share">'+bar(r.amount,all.amount)+pct(r.amount,all.amount)+'</div></td><td>'+volume(r.volume)+'</td><td>'+volume(r.excess)+'</td><td>'+
    (r[sideKey()]?amount(r[sideKey()]):'—')+'</td><td>'+r.count+' 根</td><td>'+r.ratio.toFixed(1)+'×</td><td>'+(group==='time'?r.size+' 只':r.last)+'</td><td>'+icon('right')+'</td></tr>').join('')||
    '<tr><td class="empty" colspan="10">截至 '+data.until+'，暂无达到门槛的量柱</td></tr>';
  $('#export').disabled=!shown.length;
}
function csv(){
  const rows=[['交易日期','截至',groupTitle(),group==='code'?'基金代码':'覆盖ETF数','指数','异动成交额（元）','金额占比','异动成交量（手）','超基准量（手）','买入线索额（元）','卖出线索额（元）','量柱数','最高倍量','最近异动','口径'],
    ...shown.map(r=>[data.date,data.until,rowName(r),group==='code'?r.label:r.size,group==='code'?funds.get(r.label).index:group==='index'?r.label:'',r.amount.toFixed(2),pct(r.amount,all.amount,4),r.volume,r.excess,r.buy.toFixed(2),r.sell.toFixed(2),r.count,r.ratio.toFixed(3),r.last,'分钟价量推算，无法确认交易主体'])];
  const text=rows.map(row=>row.map(v=>'"'+String(v).replaceAll('"','""')+'"').join(',')).join('\r\n');
  const url=URL.createObjectURL(new Blob(['\uFEFF'+text],{type:'text/csv;charset=utf-8;'}));
  const a=document.createElement('a');a.href=url;a.download='ETF量能_'+data.date+'_'+groupTitle()+(mode==='live'?'':'_复盘')+'.csv';
  a.click(); setTimeout(()=>URL.revokeObjectURL(url),10000);
}
function minute(t){
  const [h,m]=t.split(':').map(Number); return h*60+m-570-(h>=13?90:0);
}
const colors={'1':'#cf4858','-1':'#12947f','0':'#c48e27',sum:'#3766cc'};
const dirNames={'1':'上涨','-1':'下跌','0':'平价或未知'};
function metricSet(k){
  metric=k;$$('[data-metric]').forEach(b=>b.setAttribute('aria-pressed',b.dataset.metric===k));draw();
}
function draw(){
  if(!data)return;
  const box=$('#chart'), svg=$('#plot'), w=box.clientWidth, h=box.clientHeight;
  if(!w||!h)return;
  $('#tip').hidden=true;
  $('#unit').textContent=metric==='amount'?'元':'手';
  const small=w<540, rem=parseFloat(getComputedStyle(document.documentElement).fontSize);
  const size=small?10.5:Math.max(11,rem*.69), maxLen=metric==='amount'?5.25:6.3;
  const left=size*(maxLen-.08), right=w-size*(maxLen+.5), top=1.2*size, bottom=h-2.9*size;
  const points=byTime.map(g=>{
    const segs=[-1,0,1].map(k=>({k,v:hidden.has(String(k))?0:total(g.rows.filter(e=>e.direction===k),metric)}));
    return {...g,segs,v:total(segs,'v'),i:minute(g.label)};
  });
  const sum=total(points,'v'), peak=points.reduce((p,t)=>!p||p.v<t.v?t:p,null);
  const wide=byTime.reduce((p,t)=>!p||p.size<t.size?t:p,null);
  const X=i=>left+(right-left)*i/240,Y=z=>bottom-(bottom-top)*z;
  const label=(x,y,s,anchor='start',c='#758195')=>'<text x="'+x+'" y="'+y+'" text-anchor="'+anchor+'" fill="'+c+'" dominant-baseline="central">'+s+'</text>';
  const line=(x,y,x2,y2,c,d='')=>'<line x1="'+x+'" x2="'+x2+'" y1="'+y+'" y2="'+y2+'" stroke="'+c+'" stroke-dasharray="'+d+'"/>';
  const axis=v=>!v?'0':metric==='volume'||metric==='excess'?(v>=1e4?Number((v/1e4).toFixed(2))+'万':Math.round(v)):v>=1e8?(v/1e8).toFixed(2)+'亿':v>=1e4?(v/1e4).toFixed(2)+'万':Math.round(v);
  let out='<defs><linearGradient id="shade" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#739df2" stop-opacity=".19"/><stop offset="1" stop-color="#739df2" stop-opacity=".025"/></linearGradient></defs>';
  for(let j=0;j<=4;j++){
    const y=Y(j/4);
    out+=line(left,y,right,y,'#e9eef5',j?'3 4':'none');
    if(sum){
      out+=label(left-6,y,axis(peak.v*j/4),'end');
      if(!hidden.has('sum'))out+=label(right+6,y,axis(sum*j/4),'start','#4069be');
    }
  }
  ['09:30','10:30','11:30 / 13:00','14:00','15:00'].forEach((s,j)=>{
    if(small&&j%2)return;
    if(j>0&&j<4)out+=line(X(j*60),top,X(j*60),bottom,'#f1f4f8','3 5');
    out+=label(X(j*60),bottom+size*1.28,s,j===0?'start':j===4?'end':'middle');
  });
  let path='M'+left+' '+bottom,rects='',acc=0;
  const bw=Math.max(1,(right-left)/240*.76);
  for(const g of points){
    const x=X(g.i);let below=0;
    for(const s of g.segs){
      if(!s.v) continue;
      const y=Y((below+s.v)/peak.v);
      rects+='<rect x="'+(x-bw/2)+'" y="'+y+'" width="'+bw+'" height="'+Math.max(.75,Y(below/peak.v)-y)+'" fill="'+colors[s.k]+'"/>';
      below+=s.v;
    }
    acc+=g.v;g.acc=acc;
    if(sum)path+='H'+x+'V'+Y(acc/sum);
  }
  const end=X(minute(data.until));path+='H'+end;
  if(sum&&!hidden.has('sum'))out+='<path d="'+path+'V'+bottom+'H'+left+'Z" fill="url(#shade)"/>';
  out+=rects;
  if(sum&&!hidden.has('sum')) out+='<path d="'+path+'" stroke="'+colors.sum+'" stroke-width="'+Math.max(1.7,rem*.12)+'" stroke-linejoin="round" fill="none"/><circle cx="'+end+'" cy="'+top+'" r="'+Math.max(size*.28,3)+'" fill="'+colors.sum+'" stroke="white" stroke-width="1.3"/>';
  if(!sum)out+=label((left+right)/2,(top+bottom)/2,events.length?'请在图例中选择方向':'暂无异动','middle');
  svg.setAttribute('viewBox','0 0 '+w+' '+h);svg.style.fontSize=size+'px';
  svg.innerHTML=out+'<line id="guide" x1="0" x2="0" y1="'+top+'" y2="'+bottom+'" stroke="#869ac0" stroke-dasharray="4 3" visibility="hidden"/>';
  plotInfo={points:points.filter(p=>p.v>0),X,left,right,w,h};
  selectedMinute=null;
  $('#peaks').innerHTML=(sum?'<button data-time="'+peak.label+'">峰值 <b>'+peak.label+'</b> <strong>'+format(peak.v)+'</strong>'+icon('right')+'</button>':'')+
    (wide?'<button data-time="'+wide.label+'">覆盖最广 <b>'+wide.label+'</b> <strong>'+wide.size+' 只</strong>'+icon('right')+'</button>':'');
}
function tip(g){
  if(!g)return;
  selectedMinute=g;
  const {w,h,X}=plotInfo, x=X(g.i);
  const rule=$('#guide');rule.setAttribute('x1',x);rule.setAttribute('x2',x);rule.setAttribute('visibility','visible');
  const el=$('#tip');el.hidden=false;
  el.innerHTML='<div><strong>'+g.label+'</strong><span>'+g.size+' 只 ETF</span></div>'+g.segs.filter(s=>s.v>0).map(s=>
    '<div><span style="color:'+colors[s.k]+'">'+dirNames[s.k]+'</span><b>'+format(s.v)+'</b></div>').join('')+
    '<div><span>合计</span><strong>'+format(g.v)+'</strong></div>'+(!hidden.has('sum')?'<div><span>累计</span><strong>'+format(g.acc)+'</strong></div>':'')+'<div class="mini">点击查看量柱明细</div>';
  el.style.left=Math.max(0,Math.min(w-el.offsetWidth,x>w*.5?x-el.offsetWidth-10:x+10))+'px';
  el.style.top=Math.max(0,(h-el.offsetHeight)/2)+'px';
}
function clearTip(){
  $('#tip').hidden=true;
  $('#guide')?.setAttribute('visibility','hidden');selectedMinute=null;
}
function nearest(ev){
  if(!plotInfo)return;
  const x=ev.clientX-$('#chart').getBoundingClientRect().left;
  let g,dist=Infinity;
  for(const p of plotInfo.points){const delta=Math.abs(x-plotInfo.X(p.i));if(delta<dist){dist=delta;g=p}}
  return g;
}
function dialog(title,html){
  clearTip();
  $('#modalTitle').textContent=title;
  $('#modalBody').innerHTML=html;$('#modal').scrollTop=0;
  if(!$('#modal').open)$('#modal').showModal();
}
function grid(heads,rows){
  return '<div class="tablewrap"><table><thead><tr>'+heads.map(h=>'<th>'+h+'</th>').join('')+'</tr></thead><tbody>'+
    (rows.map(cells=>'<tr>'+cells.map(c=>'<td>'+c+'</td>').join('')+'</tr>').join('')||'<tr><td class="empty" colspan="'+heads.length+'">暂无符合条件的量柱</td></tr>')+'</tbody></table></div>';
}
function detail(r,title){
  const list=r.rows.slice().sort((a,b)=>a.time.localeCompare(b.time)||b.amount-a.amount);
  const heading='<div class="pills"><span>'+r.count+' 根 · '+amount(r.amount)+'</span><span class="pos">买入线索 '+amount(r.buy)+'</span><span class="neg">卖出线索 '+amount(r.sell)+'</span></div>';
  dialog(title+' · '+data.date,heading+grid(['时刻 / ETF','价格','异动成交额','成交量 / 基准','倍量','方向 / 线索'],
    list.map(e=>[e.time+'　'+esc(funds.get(e.code).name)+'<small>'+e.code+' · '+esc(e.index)+'</small>',
      e.price.toFixed(3),amount(e.amount),volume(e.volume)+'<small>'+volume(e.base)+'</small>',e.ratio.toFixed(1)+'×',
      '<span class="'+(e.direction===1?'pos':e.direction===-1?'neg':'')+'">'+dirNames[e.direction]+'</span><small>'+
      (e.clue?(e.clue===1?'买入':'卖出')+' · '+(e.same>=2?e.same+' 只同向':'单只分钟达标'):'无方向线索')+'</small>']))+
    '<p>方向比较相邻分钟的价格。线索金额为整根量柱成交额，无法确认交易主体或净买卖金额。</p>');
}
function allIndex(){
  dialog('全部指数贡献',grid(['指数','触发 ETF','异动成交额','金额占比','买入线索','卖出线索'],byIndex.map((r,i)=>[
    '<button class="link" data-idx="'+i+'">'+esc(r.label)+' '+icon('right')+'</button>',r.size+' 只',amount(r.amount),pct(r.amount,all.amount),amount(r.buy),amount(r.sell)])));
}
function pool(){
  const hits=new Map(summaries(events,'code').map(t=>[t.label,t]));
  dialog('监测范围 · '+funds.size+' 只 ETF','<p>监测范围为 12 个宽基指数的 64 只 ETF。点击有异动的基金可查看每根量柱。</p>'+
    grid(['基金名称','跟踪指数','区间成交额','异动成交额','行情状态'],[...funds.values()].sort((a,b)=>(hits.get(b.code)?.amount||0)-(hits.get(a.code)?.amount||0)).map(f=>[
      (hits.has(f.code)?'<button class="link" data-fund="'+f.code+'">'+esc(f.name)+'</button>':esc(f.name))+'<small>'+f.code+'</small>',esc(f.index),amount(f.turnover),hits.has(f.code)?amount(hits.get(f.code).amount):'—',esc(f.status)])));
}
async function method(){
  const r=data?.rules||{factor:5,minimum:30000000,strong:200000000};
  const prior=data?.previous;
  dialog('行情来源与计算规则','<div class="pills"><button data-mode="live">最新行情</button><select id="history" aria-label="已保存的交易日"><option value="">此浏览器的历史</option></select></div>'+
    '<p>监测 A 股宽基 ETF 放量，寻找市场俗称的“国家队”买卖线索。公开分钟行情没有账户身份。每笔成交都有买卖双方，线索无法证明任何机构的交易，也不表示净流入或净流出。</p>'+
    '<h3>行情与时间</h3><p>行情来自腾讯财经。页面可见时，浏览器在沪深交易时段每分钟查询一次，按北京时间标记。只汇总截至共同时间的有效数据，剔除午间重复点和盘后记录。行情可能延迟。'+
    (data?'当前覆盖 '+data.funds.filter(f=>f.turnover!==null).length+' / '+funds.size+' 只，'+(data.checked?'数据核对时间 '+data.checked.slice(0,19).replace('T',' ')+'。':'当前为分时数据。')+'<button class="link" data-pool>查看监测名单</button>':'')+'</p>'+
    '<h3>异动与同步</h3><p>每只 ETF 分别计算此前 4 个交易日同一分钟的成交量中位数。基准为正、分钟成交量达到基准 '+r.factor+' 倍且成交额至少 '+amount(r.minimum)+' 时计入异动。超基准量为这些量柱成交量减去对应的基准量。至少两只 ETF 同一分钟异动算一个同步时段。</p>'+
    '<h3>买卖线索</h3><p>分钟价格较上一分钟上涨或下跌，同时满足以下任一条件时计入相应方向的线索。其一，同分钟至少两只 ETF 同向异动。其二，单只 ETF 这分钟成交额达到 '+amount(r.strong)+'。平价或方向未知不计。点击第四张卡片可切换买卖方向。</p>'+
    '<div class="pills"><button data-dir="1">查看买入线索</button><button data-dir="-1">查看卖出线索</button></div>'+
    '<h3>前日同期与历史</h3><p>按上一交易日相同截止时间比较，优先使用本地完整记录。'+
    (prior&&prior.samples<4?'本次历史只有 5 个交易日，带 * 的前日比较使用 3 日中位数，和四日口径可能有差异。':'')+
    '收齐行情后，在当前浏览器内保存最近 30 个有记录的交易日，每天保留最新一份。换电脑后会重新读取行情，历史记录不会跨设备同步。</p>'+
    '<p><a target="_blank" rel="noopener" href="https://www.sse.com.cn/lawandrules/sselawsrules2025/stocks/exchange/c/c_20260424_10816482.shtml">上交所交易规则第 5.2.2 条 · 即时行情字段</a></p>');
  try{const days=ETFData.days();if($('#history'))for(const day of days)$('#history').add(new Option(day,day))}catch{}
}
function toast(message){
  $('#toast').textContent=message;$('#toast').hidden=false;clearTimeout(toastId);
  toastId=setTimeout(()=>$('#toast').hidden=true,3200);
}
function sync(state){
  live=state;
  const key=live.data?.checked||'';
  if(mode==='live'&&key&&key!==version){version=key;show(live.data)}
  else renderStatus();
}
async function reload(){
  if(mode!=='live')return;
  if(!await ETFData.refresh(true))toast(live?.busy?'正在同步分钟行情':'刚刚已同步，请稍后再试');
}
function setMode(m){
  const snapshot=m==='live'?live?.data:ETFData.read(m);
  if(!snapshot){toast('未能读取该日数据，请先同步行情');return}
  mode=m;
  if(m==='live')version=snapshot.checked;
  show(snapshot);
  $('#modal').close();
}
function openHistory(){
  const days=ETFData.days();
  const rows=days.map(day=>ETFData.read(day)).filter(Boolean);
  dialog('历史回看','<p>仅在当前浏览器保存最近 30 个交易日的完整汇总。点击日期查看当时的结果。</p>'+
    (rows.length?grid(['交易日','截至','异动成交额','触发 ETF','量柱数'],rows.map(d=>[
      '<button class="link" data-mode="'+d.date+'">'+d.date+' '+icon('right')+'</button>',d.until,amount(total(d.events,'amount')),
      new Set(d.events.map(e=>e.code)).size+' 只',d.events.length+' 根'])):'<p>尚未保存记录，收齐监测名单的分时数据后会自动保存。</p>'));
}
$('#overview').onclick=e=>{
  const el=e.target.closest('[data-action]');if(!el||!data)return;
  const action=el.dataset.action;
  if(action==='switch'){
    side*=-1;if(['buy','sell'].includes(sortBy))sortBy=sideKey();renderStats();table();
    $('#overview [data-action="switch"]').focus({preventScroll:true});
  }
  else if(action==='pool')pool();
  else if(action==='method')method();
  else metricSet(action);
};
$('#metrics').onclick=e=>{if(e.target.dataset.metric)metricSet(e.target.dataset.metric)};
$('#legend').onclick=e=>{
  const b=e.target.closest('button');if(!b||!data)return;
  const k=b.dataset.line;
  if(hidden.has(k))hidden.delete(k);else hidden.add(k);
  b.setAttribute('aria-pressed',!hidden.has(k));draw();
};
$('#chart').onpointermove=e=>{if(e.pointerType!=='touch')tip(nearest(e))};
$('#chart').onpointerleave=clearTip;
$('#chart').onblur=clearTip;
$('#chart').onclick=e=>{const g=nearest(e);if(g)detail(g,g.label+' 异动明细')};
$('#chart').onkeydown=e=>{
  if(!plotInfo?.points.length)return;
  const pts=plotInfo.points,i=pts.indexOf(selectedMinute);
  if(['ArrowLeft','ArrowRight'].includes(e.key)){e.preventDefault();tip(pts[(i<0?(e.key==='ArrowLeft'?pts.length-1:0):(i+(e.key==='ArrowLeft'?-1:1)+pts.length)%pts.length)])}
  if(e.key==='Escape')clearTip();
  if(e.key==='Enter'&&selectedMinute)detail(selectedMinute,selectedMinute.label+' 异动明细');
};
$('#peaks').onclick=e=>{
  const b=e.target.closest('button');if(!b)return;
  const g=byTime.find(t=>t.label===b.dataset.time);detail(g,g.label+' 异动明细');
};
$('#more').onclick=()=>{if(data)allIndex()};
$('#tabs').onclick=e=>{
  const b=e.target.closest('button');if(!b||!data)return;
  group=b.dataset.group;$$('[data-group]').forEach(el=>el.setAttribute('aria-pressed',el===b));table();
};
$('#sort').onchange=e=>{sortBy=e.target.value;descending=true;table()};
$('#export').onclick=()=>{if(shown.length)csv()};
$('#summary').onclick=e=>{
  const header=e.target.closest('[data-sort]'),row=e.target.closest('[data-row]');
  if(header){
    descending=sortBy!==header.dataset.sort||!descending;sortBy=header.dataset.sort;table();
  }else if(row){
    const g=shown[Number(row.dataset.row)];detail(g,rowName(g));
  }
};
$('#source').onclick=$('#footRule').onclick=$('#explain').onclick=method;
$('#mode').onclick=()=>mode==='live'?openHistory():setMode('live');
$('#close').onclick=()=>$('#modal').close();
$('#modal').onclick=e=>{const box=$('#modal').getBoundingClientRect();if(e.target===$('#modal')&&(e.clientX<box.left||e.clientX>box.right||e.clientY<box.top||e.clientY>box.bottom))$('#modal').close()};
$('#modalBody').onchange=e=>{if(e.target.id==='history'&&e.target.value)setMode(e.target.value)};
document.addEventListener('click',e=>{
  const btn=e.target.closest('button');if(!btn)return;
  const d=btn.dataset;
  if(d.idx!==undefined){const g=byIndex[Number(d.idx)];if(g)detail(g,g.label)}
  if(d.mode)setMode(d.mode);
  if(d.dir&&data)detail(aggregate(events.filter(x=>x.clue===Number(d.dir))),d.dir==='1'?'买入线索':'卖出线索');
  if(d.pool!==undefined&&data)pool();
  if(d.fund)detail(aggregate(events.filter(x=>x.code===d.fund)),funds.get(d.fund).name);
  if(btn.id==='refresh'||btn.id==='retry')reload();
});
new ResizeObserver(draw).observe($('#chart'));
ETFData.start(sync);
