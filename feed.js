'use strict';

// Only the ETF list comes from this site. Quotes go straight to the finance
// endpoint, and complete daily summaries stay in this browser.
const ETFData = (() => {
  const prefix='etf-flow-monitor:v1:';
  const historyLimit=30;
  const live={data:null, busy:false, total:64, done:0, error:'', storage:true};
  const cache=Object.create(null);
  let pool=[], lastAttempt=0, nextUpdate=0, retryMinuteAt=0, updateView=()=>{};
  const timeInChina=()=>new Date(Date.now()+8*3600000).toISOString().slice(0,19)+'+08:00';
  const complete=snapshot=>snapshot.funds.every(f=>f.turnover!==null);
  const coverage=snapshot=>snapshot.funds.filter(f=>f.turnover!==null).length;
  function clock(){
    const stamp=timeInChina(), time=stamp.slice(11,16);
    const weekday=new Date(stamp.slice(0,10)+'T00:00:00Z').getUTCDay();
    live.now=stamp;
    if(!weekday||weekday===6||time<'09:30'||time>'15:03')live.phase='休市';
    else if(time>'11:32'&&time<'13:00')live.phase='午间休市';
    else live.phase=time>'15:00'?'收盘核对':'交易时段';
    return stamp;
  }
  function days(){
    try{
      return Object.keys(localStorage).filter(k=>k.startsWith(prefix))
        .map(k=>k.slice(prefix.length)).filter(k=>/^\d{4}-\d\d-\d\d$/.test(k)).sort().reverse();
    }catch{live.storage=false;return []}
  }
  function read(day){
    if(!day||!pool.length)return null;
    try{
      const d=JSON.parse(localStorage.getItem(prefix+day));
      if(!d||d.date!==day||!/^\d{4}-\d\d-\d\d$/.test(day)||!/^\d\d:\d\d$/.test(d.until)||
        !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\+08:00$/.test(d.checked)||
        !/^\d{4}-\d\d-\d\d$/.test(d.previous.date)||![3,4].includes(d.previous.samples)||
        ![d.previous.amount,d.previous.volume].every(Number.isFinite)||
        !Array.isArray(d.events)||d.funds.length!==pool.length||
        !d.funds.every((f,i)=>pool[i].code===f.code&&Number.isFinite(f.turnover))||
        !d.events.every(e=>pool.some(f=>f.code===e.code)&&/^\d\d:\d\d$/.test(e.time)&&
          [e.price,e.amount,e.volume,e.base,e.direction,e.clue,e.same].every(Number.isFinite)&&e.base>0))return null;
      d.funds=d.funds.map((f,i)=>({...pool[i],turnover:f.turnover,status:'腾讯财经'}));
      d.rules={factor:5,minimum:30000000,strong:200000000};
      return d;
    }catch{return null}
  }
  function save(data){
    if(!complete(data))return;
    try{
      const prior=read(data.date);
      if(prior&&prior.until>data.until)return;
      localStorage.setItem(prefix+data.date,JSON.stringify(data));
      for(const key of days().slice(historyLimit))localStorage.removeItem(prefix+key);
      live.storage=true;
    }catch{live.storage=false}
  }
  function compare(snapshot){
    const prev=snapshot.previous, old=read(prev.date);
    if(!old||old.until<snapshot.until)return;
    const codes=new Set(snapshot.funds.filter(f=>f.turnover!==null).map(f=>f.code));
    const rows=old.events.filter(e=>e.time<=snapshot.until&&codes.has(e.code));
    prev.amount=rows.reduce((a,e)=>a+e.amount,0);
    prev.volume=rows.reduce((a,e)=>a+e.volume,0);
    prev.samples=4;
  }
  async function json(url,ms=6500){
    const controller=new AbortController();
    const timer=setTimeout(()=>controller.abort(),ms);
    try{
      const response=await fetch(url,{signal:controller.signal,credentials:'omit',referrerPolicy:'no-referrer',cache:'no-store'});
      if(!response.ok)throw Error('HTTP '+response.status);
      return await response.json();
    }finally{clearTimeout(timer)}
  }
  async function quotes(code,today){
    const symbol=(code.startsWith('5')?'sh':'sz')+code;
    const previous=cache[code];
    const short=live.phase==='交易时段'&&Date.now()>=retryMinuteAt&&
      previous&&previous[today]&&Object.keys(previous).length===5;
    for(const kind of short?['minute','day']:['day']){
      try{
        const response=await json('https://web.ifzq.gtimg.cn/appstock/app/'+kind+'/query?code='+symbol);
        const received=ETFEngine.parse(response,code);
        const newest=Object.keys(received).sort().at(-1);
        if(!newest||newest>today||kind==='minute'&&newest!==today)continue;
        const old=previous?.[newest];
        if(old&&Object.keys(old).length>Object.keys(received[newest]).length)continue;
        const combined=kind==='minute'?{...previous,...received}:received;
        const keys=Object.keys(combined).sort().slice(-5);
        if(keys.length!==5||keys.slice(0,-1).some(d=>Object.keys(combined[d]).length!==241))continue;
        cache[code]=Object.fromEntries(keys.map(day=>[day,combined[day]]));
        return cache[code];
      }catch{
        // Fall back to five-day quotes for the whole batch if the short feed fails.
        if(kind==='minute')retryMinuteAt=Date.now()+5*60000;
      }
    }
    return null;
  }
  async function refresh(manual=false){
    const stamp=clock();
    if(live.busy||Date.now()-lastAttempt<12000||(!manual&&Date.now()<nextUpdate))return false;
    lastAttempt=Date.now();
    live.busy=true;live.done=0;live.error='';updateView(live);
    try{
      if(!pool.length){
        const list=await json('./funds.json');
        if(!Array.isArray(list)||list.length!==64||new Set(list.map(f=>f.code)).size!==64||
          !list.every(f=>/^[15]\d{5}$/.test(f.code)))throw Error('funds');
        pool=list;
        const cached=read(days()[0]);
        if(cached&&cached.date<=stamp.slice(0,10)){live.data=cached;updateView(live)}
      }
      const current=Object.create(null);
      let cursor=0;
      async function worker(){
        while(cursor<pool.length){
          const {code}=pool[cursor++];
          const result=await quotes(code,stamp.slice(0,10));
          if(result)current[code]=result;
          live.done++;
          if(live.done%4===0)updateView(live);
        }
      }
      await Promise.all(Array.from({length:6},worker));
      if(!Object.keys(current).length)throw Error('network');
      const snapshot=ETFEngine.build(pool,current,clock());
      const previous=live.data;
      if(previous&&(previous.date+previous.until>snapshot.date+snapshot.until||
          (previous.date+previous.until===snapshot.date+snapshot.until&&coverage(previous)>coverage(snapshot)))){
        throw Error('behind');
      }
      compare(snapshot);
      save(snapshot);
      live.data=snapshot;
    }catch(error){
      live.error=error.message==='funds'?'监测名单读取失败。':error.message==='behind'?'行情返回较早或不完整，保留上次有效数据。':
        '行情暂不可用，请检查当前网络能否访问腾讯财经。'+(live.data?'当前显示上次有效数据。':'');
    }finally{
      live.busy=false;
      const currentTime=clock();
      const running=live.phase==='交易时段'||live.phase==='收盘核对';
      if(running){
        nextUpdate=Math.floor(Date.now()/60000)*60000+66000;
      }else if(live.error||!live.data||!complete(live.data))nextUpdate=Date.now()+120000;
      else{
        const time=currentTime.slice(11,16);
        const next=time<'09:30'?'09:30':time<'13:00'?'13:00':'09:30';
        let date=new Date(currentTime.slice(0,10)+'T'+next+':06+08:00').getTime();
        if(date<=Date.now())date+=86400000;
        nextUpdate=date;
      }
      updateView(live);
    }
    return true;
  }
  function start(onUpdate){
    updateView=onUpdate;
    refresh();
    const check=()=>{
      if(document.hidden)return;
      clock();
      if(Date.now()>=nextUpdate)refresh();
      else updateView(live);
    };
    setInterval(check,2000);
    document.addEventListener('visibilitychange',check);
    window.addEventListener('online',()=>refresh(true));
    window.addEventListener('pageshow',check);
  }
  return {start,refresh,read,days};
})();
