import{a as g}from"./chunk-D5NZC36A.js";var n=g(v=>{v.read=function(N,r,x,s,o){var t,a,h=o*8-s-1,p=(1<<h)-1,f=p>>1,i=-7,M=x?o-1:0,c=x?-1:1,w=N[r+M];for(M+=c,t=w&(1<<-i)-1,w>>=-i,i+=h;i>0;t=t*256+N[r+M],M+=c,i-=8);for(a=t&(1<<-i)-1,t>>=-i,i+=s;i>0;a=a*256+N[r+M],M+=c,i-=8);if(t===0)t=1-f;else{if(t===p)return a?NaN:(w?-1:1)*(1/0);a=a+Math.pow(2,s),t=t-f}return(w?-1:1)*a*Math.pow(2,t-s)};v.write=function(N,r,x,s,o,t){var a,h,p,f=t*8-o-1,i=(1<<f)-1,M=i>>1,c=o===23?Math.pow(2,-24)-Math.pow(2,-77):0,w=s?0:t-1,d=s?1:-1,I=r<0||r===0&&1/r<0?1:0;for(r=Math.abs(r),isNaN(r)||r===1/0?(h=isNaN(r)?1:0,a=i):(a=Math.floor(Math.log(r)/Math.LN2),r*(p=Math.pow(2,-a))<1&&(a--,p*=2),a+M>=1?r+=c/p:r+=c*Math.pow(2,1-M),r*p>=2&&(a++,p/=2),a+M>=i?(h=0,a=i):a+M>=1?(h=(r*p-1)*Math.pow(2,o),a=a+M):(h=r*Math.pow(2,M-1)*Math.pow(2,o),a=0));o>=8;N[x+w]=h&255,w+=d,h/=256,o-=8);for(a=a<<o|h,f+=o;f>0;N[x+w]=a&255,w+=d,a/=256,f-=8);N[x+w-d]|=I*128}});export{n as a};
/*! Bundled license information:

ieee754/index.js:
  (*! ieee754. BSD-3-Clause License. Feross Aboukhadijeh <https://feross.org/opensource> *)
*/
