/* QR Model 2, version 2-L, byte mode, mask 0. Fixed 27-character ASCII payment code. */
function qrSvg(value){
 const bytes=new TextEncoder().encode(value);if(bytes.length>32)throw Error('QR payload too long');
 const bits=[];const push=(x,n)=>{for(let i=n-1;i>=0;i--)bits.push((x>>>i)&1)};
 push(4,4);push(bytes.length,8);for(const b of bytes)push(b,8);push(0,Math.min(4,272-bits.length));while(bits.length%8)bits.push(0);
 const data=[];for(let i=0;i<bits.length;i+=8)data.push(bits.slice(i,i+8).reduce((a,b)=>a*2+b,0));for(let i=0;data.length<34;i++)data.push(i%2?17:236);
 const mul=(a,b)=>{let z=0;while(b){if(b&1)z^=a;b>>=1;a<<=1;if(a&256)a^=285}return z};
 let gen=[1],root=1;for(let i=0;i<10;i++){const next=Array(gen.length+1).fill(0);gen.forEach((x,j)=>{next[j]^=x;next[j+1]^=mul(x,root)});gen=next;root=mul(root,2)}
 const rem=[...data,...Array(10).fill(0)];for(let i=0;i<34;i++){const f=rem[i];for(let j=0;j<gen.length;j++)rem[i+j]^=mul(gen[j],f)}
 const all=[...data,...rem.slice(34)].flatMap(x=>Array.from({length:8},(_,i)=>(x>>(7-i))&1));
 const n=25,m=Array.from({length:n},()=>Array(n).fill(null));const set=(x,y,v)=>{if(x>=0&&x<n&&y>=0&&y<n)m[y][x]=v};
 function finder(cx,cy){for(let y=-4;y<=4;y++)for(let x=-4;x<=4;x++){const d=Math.max(Math.abs(x),Math.abs(y));set(cx+x,cy+y,d!==2&&d!==4?1:0)}}
 finder(3,3);finder(21,3);finder(3,21);for(let i=8;i<17;i++){set(i,6,i%2?0:1);set(6,i,i%2?0:1)}
 for(let y=-2;y<=2;y++)for(let x=-2;x<=2;x++)set(18+x,18+y,Math.max(Math.abs(x),Math.abs(y))!==1?1:0);
 const f=0x77c4,fb=i=>(f>>i)&1;for(let i=0;i<6;i++)set(8,i,fb(i));set(8,7,fb(6));set(8,8,fb(7));set(7,8,fb(8));for(let i=9;i<15;i++)set(14-i,8,fb(i));for(let i=0;i<8;i++)set(n-1-i,8,fb(i));for(let i=8;i<15;i++)set(8,n-15+i,fb(i));set(8,n-8,1);
 let pos=0,up=true;for(let right=n-1;right>=1;right-=2){if(right===6)right--;for(let i=0;i<n;i++){const y=up?n-1-i:i;for(let j=0;j<2;j++){const x=right-j;if(m[y][x]===null)m[y][x]=(all[pos++]||0)^((x+y)%2===0?1:0)}}up=!up}
 return '<svg class="qr" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 33 33" role="img" aria-label="Demo payment QR code" shape-rendering="crispEdges"><rect width="33" height="33" fill="white"/><path fill="black" d="'+m.flatMap((row,y)=>row.map((v,x)=>v?'M'+(x+4)+' '+(y+4)+'h1v1h-1z':'')).join('')+'"/></svg>';
}
