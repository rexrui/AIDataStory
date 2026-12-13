// Internal symbol names only. Both server and browser rows reference the same paths.
const paths = {
  prompt:'M5 4h14q2 0 2 2v10q0 2-2 2H9l-5 4v-4q-1 0-1-2V6q0-2 2-2ZM7 9l3 2-3 2m6 0h4',
  skill:'M2 7l10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5',
  tool:'M14 6l4 4m-2-6 2-2m2 6 2-2M12 6l6 6-3 3q-3 3-6 0t0-6zM9 15l-5 5H2',
  agent:'M12 7V3m-1 0h2M6 7h12a3 3 0 0 1 3 3v7a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3v-7a3 3 0 0 1 3-3ZM1 12v3m22-3v3M9 12v3m6-3v3',
  ai_app:'M3 3h7v7H3zm11 0h7v7h-7zM3 14h7v7H3zm11 0h7v7h-7z',
  all:'M4 4h16v16H4zM4 10h16M10 10v10',
  public:'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM2 12h20M12 2q-8 10 0 20 8-10 0-20',
  private:'M6 10h12q2 0 2 2v7q0 2-2 2H6q-2 0-2-2v-7q0-2 2-2ZM7 10V7a5 5 0 0 1 10 0v3m-5 5v2',
  draft:'M14 3H5v18h14v-9M9 12L19 2l3 3-10 10-4 1z',
  hidden:'M3 3l18 18M9 5q8-2 13 7l-3 4M6 7l-4 5q6 10 15 6M9 9a4 4 0 0 0 6 6',
  deleted:'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7',
  star:'M12 2l3 6.5 7 1-5 5 1.2 7-6.2-3.4-6.2 3.4 1.2-7-5-5 7-1z',
  send:'M12 20V4m-7 7 7-7 7 7',
  add:'M12 5v14M5 12h14',
  search:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6',
  locate:'M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0ZM12 2v5m0 10v5M2 12h5m10 0h5M11 12h2',
  list:'M4 6h1m4 0h11M4 12h1m4 0h11M4 18h1m4 0h11',
  graph:'M7 7l10 3M6 9l3 8m3 1 6-5M8 6a3 3 0 1 1-6 0 3 3 0 1 1 6 0Zm14 5a3 3 0 1 1-6 0 3 3 0 1 1 6 0Zm-9 8a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z',
  spark:'M10 4q1 8 9 9-8 1-9 9-1-8-9-9 8-1 9-9ZM19 2v6m-3-3h6'
};
export const mark=(id:string)=>`<svg class="ix-icon" aria-hidden="true"><use href="#ix-${id}"/></svg>`;
export const symbols=`<svg width="0" height="0" aria-hidden="true" class="ix-symbols"><defs>${
  Object.entries(paths).map(([id,d])=>`<symbol id="ix-${id}" viewBox="0 0 24 24"><path d="${d}"/></symbol>`).join('')
}</defs></svg>`;

// Small, deterministic sky. No idle animation or network requests.
const stars=[[88,65],[170,42],[227,72],[321,29],[406,57],[460,45],[520,78],[609,31],[678,53]];
export const sky=`<svg class="ix-sky" aria-hidden="true" viewBox="0 0 740 112" preserveAspectRatio="none">
<defs>
 <radialGradient id="starlight"><stop stop-color="currentColor" stop-opacity=".8"/><stop offset=".24" stop-color="currentColor" stop-opacity=".22"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/></radialGradient>
 <g id="ix-sunburst"><circle r="23" fill="url(#starlight)"/><path fill="currentColor" d="M0-11Q1-1 10 0Q1 1 0 11Q-1 1-10 0Q-1-1 0-11"/><circle r="2" fill="var(--ix-core)"/></g>
</defs>
<g opacity=".32" fill="url(#starlight)"><ellipse cx="318" cy="35" rx="148" ry="70"/><ellipse cx="600" cy="34" rx="118" ry="68"/></g>
<g stroke="currentColor" fill="none" stroke-width=".65">
 <path opacity=".27" d="M0 99Q376 -30 740 74M24 108Q347 -49 733 94M0 98Q450 52 740 8M170 42 262 20 321 29 363 86 406 57 520 78 552 26 609 31 640 91 678 53"/>
 <path opacity=".18" stroke-dasharray="2 4" d="M20 22Q353 115 716 45M88 65 117 24 170 42 206 94 227 72 262 20M460 45 552 26 520 78 640 91"/>
 <polyline points="${stars.join(' ')}" stroke-width="1" opacity=".76"/>
</g>
<g fill="currentColor">${Array.from({length:188},(_,i)=>`<circle cx="${(i*347)%734}" cy="${(i*i*29+13*i)%107+3}" r="${i%9===0?1.2:.65}" opacity=".${i%6+2}"/>`).join('')}</g>
${stars.map(([x,y],i)=>`<g transform="translate(${x} ${y}) scale(${i===3||i===7?1.15:i%2?.7:.45})"><use class="ix-point" href="#ix-sunburst"/></g>`).join('')}
</svg>`;
