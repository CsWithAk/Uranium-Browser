const $=id=>document.getElementById(id);const address=$('address');
$('addressForm').addEventListener('submit',async e=>{e.preventDefault();const result=await window.uraniumPrivate.navigate(address.value);if(!result?.ok)alert(result?.error||'Could not navigate.');});
$('back').addEventListener('click',()=>window.uraniumPrivate.action('back'));
$('forward').addEventListener('click',()=>window.uraniumPrivate.action('forward'));
$('reload').addEventListener('click',()=>window.uraniumPrivate.action('reload'));
window.uraniumPrivate.onState(state=>{if(document.activeElement!==address)address.value=state.url||'';$('back').disabled=!state.canGoBack;$('forward').disabled=!state.canGoForward;document.title=`${state.title||'Private browsing'} — Uranium`;});
window.addEventListener('keydown',e=>{const mod=e.ctrlKey||e.metaKey;if(mod&&e.key.toLowerCase()==='l'){e.preventDefault();address.focus();address.select();}if(e.key==='Escape')address.blur();});
