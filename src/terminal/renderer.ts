import assets from './vendor.json';

// Static, opaque-origin document. Only typed messages cross the bridge.
// Terminal bytes are passed to xterm.write, never embedded into markup.
export const source = {
  html: `<!doctype html><html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'none'; base-uri 'none'; form-action 'none'">
<style>${assets.css}
html,body,#shell{margin:0;height:100%;overflow:hidden;background:#17231e;color:#f7f5ee}
#shell{height:calc(100% - 49px);padding:4px 8px;box-sizing:border-box}
#keyboard{position:absolute;bottom:0;left:6px;width:calc(50% - 8px);height:44px;border:0;border-radius:10px;font:600 15px -apple-system,system-ui,sans-serif;color:#f7f5ee;background:#31483e;touch-action:manipulation}
#keyboard:active{opacity:.6}
.xterm-viewport{overscroll-behavior:contain}
</style></head><body><div id="shell"></div><button id="keyboard" disabled>Keyboard</button>
<script>${assets.xterm}
</script><script>${assets.fit}
</script><script>
'use strict';
const emit=(type,data={})=>window.ReactNativeWebView.postMessage(JSON.stringify({type,...data}));
const terminal=new Terminal({
 scrollback:2000,cursorBlink:true,fontSize:14,fontFamily:"Menlo,monospace",minimumContrastRatio:7,
 allowProposedApi:false,allowTransparency:false,disableStdin:true,
 theme:{background:'#17231e',foreground:'#f7f5ee',cursor:'#e9bd79',selectionBackground:'#bddac8',selectionForeground:'#17231e'}
});
const fit=new FitAddon.FitAddon();
const box=document.getElementById('shell');
terminal.loadAddon(fit);
terminal.open(box);
// WebKit requires the focus change to happen within a user gesture.
const keyboard=document.getElementById('keyboard');
keyboard.addEventListener('pointerdown',event=>event.preventDefault());
keyboard.addEventListener('click',()=>{
 if(keyboard.textContent==='Hide keyboard')terminal.blur();
 else {terminal.blur();terminal.focus();}
});
const textarea=terminal.textarea;
textarea.setAttribute('aria-label','Terminal input');
textarea.setAttribute('autocapitalize','off');
textarea.setAttribute('autocorrect','off');
textarea.spellcheck=false;
let ctrl=false;
const sendCtrl=value=>{ctrl=value;emit('ctrl',{value});};
terminal.onData(text=>{
 if(ctrl){
   sendCtrl(false);
   if(/^[a-zA-Z@_?]$/.test(text))text=String.fromCharCode(text==='?'?127:text.toUpperCase().charCodeAt(0)&31);
 }
 emit('input',{text});
});
const encoder=new TextEncoder();
document.addEventListener('paste',event=>{
 event.preventDefault(); event.stopImmediatePropagation();
 const text=event.clipboardData?.getData('text/plain');
 if(!text)return;
 if(encoder.encode(text).length>65536){emit('tooLarge');return}
 emit('paste',{text});
},true);
function capture(){
 const selected=terminal.getSelection();
 const lines=[];
 let truncated=false;
 if(selected)lines.push(...selected.split('\\n'));
 else{
   const buffer=terminal.buffer.active;
   const end=Math.min(buffer.length,buffer.baseY+buffer.cursorY+1);
   let i=Math.max(0,end-20);
   while(i<end&&buffer.getLine(i)?.isWrapped)i++;
   truncated=i>0;
   for(;i<end;i++){
     const line=buffer.getLine(i);
     const text=line.translateToString(!buffer.getLine(i+1)?.isWrapped);
     if(line.isWrapped&&lines.length)lines[lines.length-1]+=text;
     else lines.push(text);
   }
 }
 if(lines.length>20){lines.splice(0,lines.length-20);truncated=true}
 while(lines.length&&encoder.encode(lines.join('\\n')).length>8192){lines.shift();truncated=true}
 emit('selection',{text:lines.join('\\n'),source:selected?'selection':'recent',truncated});
}
let timer;
const resize=()=>{
 clearTimeout(timer);
 timer=setTimeout(()=>{
  fit.fit();
  emit('grid',{cols:terminal.cols,rows:terminal.rows});
 },100);
};
new ResizeObserver(resize).observe(box);
const receive=event=>{
 event.stopPropagation();
 const data=JSON.parse(event.data);
 switch(data.type){
 case 'output':
   if(data.truncated)terminal.write('\\r\\n[Earlier output unavailable]\\r\\n');
   terminal.write(Uint8Array.from(atob(data.bytes),c=>c.charCodeAt(0)));break;
 case 'enabled':
   terminal.options.disableStdin=!data.value;
   keyboard.disabled=keyboard.hidden=!data.value;
   if(!data.value)terminal.blur();
   break;
 case 'key':
   if(data.text==='ctrl')sendCtrl(!ctrl);
   else terminal.input(data.text,true);
   terminal.focus();break;
 case 'paste':terminal.paste(data.text);terminal.focus();break;
 case 'keyboard':keyboard.textContent=data.value?'Hide keyboard':'Keyboard';break;
 case 'blur':terminal.blur();break;
 case 'capture':capture();break;
 }
};
window.addEventListener('message',receive);
document.addEventListener('message',receive);
emit('ready');
resize();
</script></body></html>`,
};
