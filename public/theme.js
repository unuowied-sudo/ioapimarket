/* Shared, isolated theme controller. Runs independently of portal application boot. */
(function(){
  const root=document.documentElement;
  const button=document.getElementById('theme-toggle');
  if(!button)return;
  let saved='light';
  try{saved=localStorage.getItem('ioapimarket-theme')||'light';}catch{}
  const apply=value=>{
    const dark=value==='dark';
    root.dataset.theme=dark?'dark':'light';
    button.classList.toggle('is-dark',dark);
    button.setAttribute('aria-checked',String(dark));
    button.setAttribute('aria-pressed',String(dark));
    button.setAttribute('aria-label',dark?'Switch to light mode':'Switch to dark mode');
    button.title=dark?'Switch to light mode':'Switch to dark mode';
    const meta=document.querySelector('meta[name="theme-color"]');
    if(meta)meta.setAttribute('content',dark?'#09090b':'#fafafa');
  };
  apply(saved);
  button.addEventListener('click',()=>{
    const next=root.dataset.theme==='dark'?'light':'dark';
    apply(next);
    try{localStorage.setItem('ioapimarket-theme',next);}catch{}
  });
})();
