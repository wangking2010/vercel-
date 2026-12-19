(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const canvas = $('stage'), ctx = canvas.getContext('2d'), player = $('player');
  const scene = $('scene'), motion = $('motion'), theatre = $('theatre');
  const {sin, cos, exp, PI, abs, min, max} = Math, tau = PI * 2;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  motion.checked = reduced.matches;
  let audio, analyser, bins, url, width, height, frame, previous, playing = false;
  let clock = 0, phase = 1.4, fluxMean = 0, lastHit = -2, phrase = 0, speed = 0;
  const waves = [], edges = [30,95,220,500,1100,2400,5200,13000];
  const bands = edges.slice(1).map(() => ({x:0,v:0,raw:0,peak:.28}));
  const dust = Array.from({length:620}, () => [Math.random(),Math.random(),Math.random(),Math.random()*tau]);
  const follow = (a,b,dt,k) => a + (b-a)*(1-exp(-dt*k));
  function reset() {
    waves.length = 0; lastHit = clock-2; fluxMean = phrase = 0;
    bands.forEach(b => Object.assign(b,{x:0,v:0,raw:0,peak:.28}));
  }
  // Normalise each register separately. A transient launches a travelling packet,
  // whereas sustained tones drive damped displacement, not repeated beats.
  function listen(dt) {
    if (playing && analyser) analyser.getByteFrequencyData(bins);
    const hz = analyser ? audio.sampleRate/analyser.fftSize : 1;
    let flux = 0, total = 0;
    bands.forEach((b,i) => {
      let sum = 0, count = 0;
      if (playing && analyser) {
        for (let j=Math.ceil(edges[i]/hz); j<min(bins.length,edges[i+1]/hz); j++) {
          sum += (bins[j]/255)**2; count++;
        }
      }
      const raw = Math.sqrt(sum/max(1,count));
      b.peak = max(.22,raw,b.peak*exp(-dt*.42));
      flux += max(0,raw-b.raw)*(i<2 ? 1 : .16);
      b.raw = raw;
      const target = max(0,raw-.038)/b.peak;
      const k = 9+i*2.2;
      // Exact critically damped spring for a constant target across this frame.
      const d = b.x-target, c = b.v+k*d, decay = exp(-k*dt);
      b.x = target+(d+c*dt)*decay; b.v = (b.v-k*c*dt)*decay;
      total += b.x;
    });
    if (flux>max(.095,fluxMean*2.6) && clock-lastHit>.19) {
      waves.push({at:clock,power:min(1,flux*1.7),origin:.45+.22*sin(phase*1.7)});
      lastHit = clock;
    }
    fluxMean = follow(fluxMean,flux,dt,3);
    while (waves.length && clock-waves[0].at>2.4) waves.shift();
    phrase = follow(phrase,total/7,dt,.62);
    speed = follow(speed,playing ? .42+phrase+.55*bands[3].x : 0,dt,2.4);
    phase += speed*dt;
  }
  function halo(x,y,r,color) {
    const g = ctx.createRadialGradient(x,y,0,x,y,r);
    g.addColorStop(0,color); g.addColorStop(1,'transparent');
    ctx.fillStyle=g; ctx.fillRect(x-r,y-r,r*2,r*2);
  }
  function paint() {
    if (!ctx || !width || !height) return;
    const t=phase, w=width, h=height, size=min(w,h), gain=+$('gain').value;
    const [sub,bass,low,mid,voice,air,high]=bands.map(b=>b.x*gain);
    const orb=scene.value==='stars', sea=scene.value==='ripples';
    const hue=(orb?258:sea?198:173)+14*sin(t*.23)+voice*16;
    ctx.globalCompositeOperation='source-over'; ctx.fillStyle='#060912';ctx.fillRect(0,0,w,h);
    ctx.globalCompositeOperation='lighter';
    halo(w*(.37+.09*cos(t*.36)),h*.49,size*.7,`hsla(${hue},85%,44%,${.13+.1*phrase})`);
    halo(w*.73,h*.47,size*.56,orb?'#9b45351f':'#403ba52b');
    const n=w<600?112:196, lines=w<600?54:86;
    const wave=new Float32Array(n+1);
    for (const hit of waves) {
      const age=clock-hit.at;
      for(let i=0;i<=n;i++) {
        const u=i/n, dist=orb?abs(sin(PI*(u-hit.origin)))*.5:abs(u-hit.origin);
        const z=(dist-age*.49)*16;
        wave[i]+=hit.power*gain*exp(-age*1.65-z*z*.38)*cos(z*1.5)*min(1,age*24);
      }
    }
    const gradient=ctx.createLinearGradient(w*.04,h*.7,w*.96,h*.25);
    gradient.addColorStop(0,`hsl(${hue+26},83%,41%)`);
    gradient.addColorStop(.32,`hsl(${hue},86%,69%)`);
    gradient.addColorStop(.57,`hsl(${hue+50},88%,74%)`);
    gradient.addColorStop(.8,orb?'#ff946f':'#bb89ff'); gradient.addColorStop(1,'#ffbc91');
    ctx.strokeStyle=gradient;
    // Sample a deforming surface along its warp threads; bright seams mark folds.
    for(let j=0;j<lines;j++) {
      const v=j/(lines-1), q=2*v-1, seam=j%17===0;
      ctx.beginPath();
      for(let i=0;i<=n;i++) {
        const u=i/n, a=tau*u, packet=wave[i];
        let x,y;
        if(orb) {
          const angle=a+t*.105, fold=sin(a*3-t+q*1.8), tilt=cos(a*2+t*.53+q);
          const r=size*(.245+.035*sub+.048*fold+.034*tilt+.047*q+.03*packet+.017*mid*sin(5*a+t));
          x=w*.5+r*cos(angle); y=h*.49+r*sin(angle)*(.9+.1*cos(t*.39))+.045*size*q*sin(angle+t*.38);
        } else if(sea) {
          const depth=v*v, swell=sin(a*1.13-t*.81+v*4)+.36*cos(a*2.7+t+v*8);
          x=w*u; y=h*(.32+.4*depth)+size*((.045+.053*bass)*swell+.028*sin(a*2+v*6+t*1.3)*low+.054*packet*cos(6*v)+.009*air*cos(6*a+v*14-t));
        } else {
          const twist=a*1.31-t*.54+.58*sin(a*.83+t*.47)+q*.72;
          const sweep=sin(a*.93+t*.67+q*.6)+.46*cos(a*1.91-t*.52+q);
          x=w*(u*1.12-.06)+size*.054*q*cos(twist);
          y=h*.5+size*((.094+.045*low)*sweep+q*(.123+.058*sub)*cos(twist)+.054*sin(2.2*a+t*.85+q*(2+mid))+.029*voice*sin(3.2*a-t+2*q)+.058*packet*cos(q*1.6));
        }
        if(i===0) ctx.moveTo(x,y); else ctx.lineTo(x,y);
      }
      ctx.globalAlpha=(seam?.42:.075+.063*(1+sin(v*14+t*.65)))*(1+.55*air);
      ctx.lineWidth=seam?1.2:.72;ctx.stroke();
    }
    ctx.fillStyle='#dcfaff';
    for(const [u,v,z,p] of dust) {
      const drift=t*(.06+.13*z)+p, sparkle=(.5+.5*sin(drift*4+p))**4;
      const x=w*u+size*.06*sin(drift+3*v), y=h*v+size*(.043+.036*high)*cos(drift*1.31+5*u);
      const r=.37+z*z*(.7+high*.95);
      ctx.globalAlpha=min(1,.07+(.38+.43*high)*sparkle);
      ctx.beginPath();ctx.arc(x,y,r,0,tau);ctx.fill();
      if(z>.95) halo(x,y,9*r,'#94e7ff55');
    }
    ctx.globalAlpha=1;ctx.globalCompositeOperation='source-over';
  }
  function resize() {
    width=canvas.clientWidth; height=canvas.clientHeight;
    const scale=min(devicePixelRatio||1,2,Math.sqrt(2500000/max(1,width*height)));
    canvas.width=Math.round(width*scale);canvas.height=Math.round(height*scale);
    ctx?.setTransform(scale,0,0,scale,0,0);paint();
  }
  function tick(now) {
    frame=null;
    const dt=min(.065,max(0,(now-previous)/1000)); previous=now;clock+=dt;
    listen(dt);paint();
    if(playing || speed>.004 || waves.length) frame=requestAnimationFrame(tick);
  }
  function schedule() {
    cancelAnimationFrame(frame);frame=null;
    if(!ctx || document.hidden || motion.checked) return;
    previous=performance.now();frame=requestAnimationFrame(tick);
  }
  // Render a short original study in four phrases with overlapping note tails.
  let sample;
  function demo() {
    if(sample) return sample;
    const rate=22050, step=.625, count=rate*22, data=new Float32Array(count);
    const chords=[[38,57,60,64,65],[34,53,57,60,62],[41,57,60,64,67],[36,55,59,62,64]];
    function note(start,key,volume,length,kind) {
      const offset=Math.round(start*rate), f=tau*440*2**((key-69)/12);
      for(let i=0;i<length*rate && i+offset<count;i++) {
        const s=i/rate, a=f*s, envelope=min(1,s*(kind==='pad'?3:180))*exp(-4*s/length)*min(1,(length-s)*18);
        const tone=kind==='kick'?sin(a+14*(1-exp(-25*s))):kind==='hat'?Math.random()*2-1:sin(a)+.29*sin(a*2.003)+.18*sin(a*1.005);
        data[offset+i]+=volume*envelope*tone;
      }
    }
    chords.concat(chords).forEach((ch,b)=>{
      const at=b*4*step;
      ch.slice(1).forEach((k,i)=>note(at+.045*i,k,.064,4.2,'pad'));
      note(at,ch[0],.23,2.6);
      [0,1.5,2.5,3.25].forEach((beat,i)=>note(at+beat*step,ch[1+(i+b)%4]+12,.115,1.85));
      if(b>0 && b<7) {
        for(const beat of (b<4?[0,2.5]:[0,1.75,3])) note(at+beat*step,31,.42,.51,'kick');
        for(let i=1;i<8;i+=2) note(at+i*step/2,0,.08,.16,'hat');
      }
    });
    const buffer=new ArrayBuffer(44+count*2), view=new DataView(buffer);
    const text=(off,str)=>[...str].forEach((c,i)=>view.setUint8(off+i,c.charCodeAt(0)));
    text(0,'RIFF');text(8,'WAVEfmt ');text(36,'data');
    for(const [off,val] of [[4,buffer.byteLength-8],[16,16],[24,rate],[28,rate*2],[40,count*2]]) view.setUint32(off,val,true);
    for(const [off,val] of [[20,1],[22,1],[32,2],[34,16]]) view.setUint16(off,val,true);
    data.forEach((s,i)=>view.setInt16(44+i*2,32767*Math.tanh(s*1.45)*min(1,(count-i)/rate),true));
    return sample=new Blob([buffer],{type:'audio/wav'});
  }
  async function play(file,label) {
    player.pause(); if(url) URL.revokeObjectURL(url);
    const next=url=URL.createObjectURL(file); player.src=next;
    $('transport').hidden=false; $('t-title').textContent=label;
    $('t-fill').style.width='0'; $('t-time').textContent='0:00';
    $('status').textContent='正在载入：'+label;reset();
    try {
      const Audio=window.AudioContext||window.webkitAudioContext;
      if(Audio && ctx && !audio) {
        audio=new Audio();analyser=audio.createAnalyser();analyser.fftSize=2048;
        analyser.smoothingTimeConstant=.24;bins=new Uint8Array(analyser.frequencyBinCount);
        audio.createMediaElementSource(player).connect(analyser).connect(audio.destination);
      }
      await Promise.all([audio?.resume(),player.play()]);
      if(next===url) $('status').textContent=label+(analyser?' · 仅在本机分析':' · 当前浏览器仅支持播放');
    } catch(e) {
      if(next===url) $('status').textContent=e.name==='NotAllowedError'?'请点播放器的播放键。':'无法读取音频，请试试 MP3 或 WAV。';
    }
  }
  const fmt=s=>`${Math.floor(s/60)}:${String(Math.floor(s%60)).padStart(2,'0')}`;
  const sync=()=>{$('toggle').textContent=player.paused?'▶':'❚❚';$('toggle').setAttribute('aria-label',player.paused?'播放':'暂停');};
  player.onplaying=()=>{playing=true;sync();schedule();};
  player.onplay=()=>{audio?.resume();sync();};
  player.onpause=()=>{playing=false;sync();schedule();};
  for(const name of ['waiting','ended','error']) player.addEventListener(name,()=>{playing=false;sync();schedule();});
  player.onseeking=()=>{$('t-fill').style.width=(player.duration?player.currentTime/player.duration*100:0)+'%';reset();};
  player.ontimeupdate=()=>{
    if(!player.duration) return;
    $('t-fill').style.width=(player.currentTime/player.duration*100)+'%';
    $('t-time').textContent=fmt(player.currentTime);
  };
  function togglePlay() {
    if(!player.src) return;
    if(player.paused){ audio?.resume(); player.play().catch(()=>{}); } else player.pause();
  }
  $('toggle').onclick=togglePlay;
  canvas.onclick=togglePlay;
  $('t-track').onclick=e=>{
    if(!player.duration) return;
    const r=e.currentTarget.getBoundingClientRect();
    player.currentTime=(e.clientX-r.left)/r.width*player.duration;
  };
  $('demo').onclick=()=>play(demo(),'潮汐 · 内置试听');
  $('track').onchange=e=>{const file=e.target.files[0];if(file) play(file,file.name);e.target.value='';};
  theatre.ondragover=e=>e.preventDefault();
  theatre.ondrop=e=>{e.preventDefault();const file=e.dataTransfer.files[0];if(file) play(file,file.name);};
  $('full').hidden=!document.fullscreenEnabled;
  $('full').onclick=async()=>{
    try { if(document.fullscreenElement) await document.exitFullscreen(); else await theatre.requestFullscreen(); }
    catch { $('status').textContent='当前窗口不支持全屏。'; }
  };
  document.addEventListener('fullscreenchange',()=>{$('full').textContent=document.fullscreenElement?'退出全屏':'全屏 ↗';});
  scene.onchange=paint;$('gain').oninput=paint;
  motion.onchange=()=>{reset();speed=0;paint();schedule();};
  reduced.addEventListener('change',e=>{motion.checked=e.matches;motion.onchange();});
  document.addEventListener('visibilitychange',schedule);
  new ResizeObserver(resize).observe(canvas);resize();
})();
