(function(){
  "use strict";

  /* ---------------------------------------------------------------
     STATE
  --------------------------------------------------------------- */
  let vertices = [];   // {id, x, y}  (y = plan "depth", maps to world z)
  let walls = [];      // {id, a, b}  vertex ids
  let nextId = 1;
  let selectedWallIds = new Set();
  let clipboardWalls = null;
  let pasteCount = 0;

  let tool = 'wall';
  let chainStart = null; // {id: number|null, x, y} — id null means not yet committed to vertices[]

  // undo / redo
  let undoStack = [];
  let redoStack = [];
  const MAX_HISTORY = 100;
  let snapEnabled = true;
  let gridSize = 0.25;
  let wallThickness = 0.15; // meters
  let wallHeight = 2.5;     // meters

  let dragVertexId = null;
  let hoverVertexId = null;
  let hoverWallId = null;
  let mouseWorld = {x:0, y:0};

  // 2D view transform
  let view2d = { scale: 60, panX: 0, panY: 0 }; // px per meter
  let isPanning = false, panStart = null;

  /* ---------------------------------------------------------------
     PERSISTENCE
  --------------------------------------------------------------- */
  function serialize(){
    return JSON.stringify({ vertices, walls, nextId, wallThickness, wallHeight, gridSize });
  }
  function applyLoaded(data){
    if(!data) return;
    vertices = data.vertices || [];
    walls = (data.walls || []).map(w=>({ ...w, openings: w.openings || [] }));
    selectedWallIds.clear();
    nextId = data.nextId || (Math.max(0,...vertices.map(v=>v.id),...walls.map(w=>w.id))+1);
    wallThickness = data.wallThickness || 0.15;
    wallHeight = data.wallHeight || 2.5;
    gridSize = data.gridSize || 0.25;
    document.getElementById('thickness').value = Math.round(wallThickness*100);
    document.getElementById('height').value = wallHeight;
    document.getElementById('thicknessVal').textContent = Math.round(wallThickness*100)+' cm';
    document.getElementById('heightVal').textContent = wallHeight.toFixed(1)+' m';
  }
  async function autosave(){
    try{
      if(window.storage) await window.storage.set('floorplan-v1', serialize(), false);
    }catch(e){ /* best effort */ }
  }
  async function loadSaved(){
    try{
      if(window.storage){
        const res = await window.storage.get('floorplan-v1', false);
        if(res && res.value) applyLoaded(JSON.parse(res.value));
      }
    }catch(e){ /* nothing saved yet */ }
  }

  /* ---------------------------------------------------------------
     MODEL HELPERS
  --------------------------------------------------------------- */
  function snapPoint(p){
    if(!snapEnabled) return p;
    return { x: Math.round(p.x/gridSize)*gridSize, y: Math.round(p.y/gridSize)*gridSize };
  }
  function dist(a,b){ return Math.hypot(a.x-b.x, a.y-b.y); }

  function findVertexNearWorld(p, thresholdWorld){
    let best=null, bestD=thresholdWorld;
    for(const v of vertices){
      const d = dist(v,p);
      if(d<bestD){ bestD=d; best=v; }
    }
    return best;
  }

  function getOrCreateVertex(p){
    const snapThreshold = Math.max(gridSize*0.6, 0.12);
    const existing = findVertexNearWorld(p, snapThreshold);
    if(existing) return existing;
    const v = { id: nextId++, x: p.x, y: p.y };
    vertices.push(v);
    return v;
  }

  function addWall(aId, bId){
    if(aId===bId) return;
    const exists = walls.some(w => (w.a===aId&&w.b===bId)||(w.a===bId&&w.b===aId));
    if(exists) return;
    walls.push({ id: nextId++, a: aId, b: bId, openings: [] });
  }

  function pruneOrphanVertices(){
    const used = new Set();
    walls.forEach(w=>{ used.add(w.a); used.add(w.b); });
    vertices = vertices.filter(v=>used.has(v.id));
  }

  function vertexById(id){ return vertices.find(v=>v.id===id); }

  function computeVertexDegrees(){
    const deg = {};
    walls.forEach(w=>{ deg[w.a]=(deg[w.a]||0)+1; deg[w.b]=(deg[w.b]||0)+1; });
    return deg;
  }

  // Returns the wall's rectangular footprint in plan space, extending each
  // end by half the wall thickness where it meets another wall — this is
  // what closes the empty outer-corner gap where two walls join.
  function wallFootprint(wall, deg){
    const a = vertexById(wall.a), b = vertexById(wall.b);
    if(!a||!b) return null;
    const dx = b.x-a.x, dz = b.y-a.y;
    const len = Math.hypot(dx,dz);
    if(len < 1e-6) return null;
    const ux = dx/len, uz = dz/len;
    const half = wallThickness/2;
    const extA = (deg[wall.a]||0) >= 2 ? half : 0;
    const extB = (deg[wall.b]||0) >= 2 ? half : 0;
    const ax = a.x - ux*extA, az = a.y - uz*extA;
    const bx = b.x + ux*extB, bz = b.y + uz*extB;
    const px = -uz*half, pz = ux*half;
    return {
      ux, uz, px, pz,
      a: {x:ax, y:az}, b: {x:bx, y:bz},
      p0: {x:ax+px, y:az+pz}, p1: {x:ax-px, y:az-pz},
      p2: {x:bx-px, y:bz-pz}, p3: {x:bx+px, y:bz+pz}
    };
  }

  /* ---------------------------------------------------------------
     UNDO / REDO
  --------------------------------------------------------------- */
  function snapshotState(){
    return JSON.stringify({ vertices, walls, nextId });
  }
  function restoreState(snap){
    const data = JSON.parse(snap);
    vertices = data.vertices;
    walls = data.walls;
    nextId = data.nextId;
    selectedWallIds.clear();
  }
  function pushHistory(){
    undoStack.push(snapshotState());
    if(undoStack.length>MAX_HISTORY) undoStack.shift();
    redoStack = [];
    updateUndoRedoButtons();
  }
  function updateUndoRedoButtons(){
    document.getElementById('undoBtn').disabled = undoStack.length===0;
    document.getElementById('redoBtn').disabled = redoStack.length===0;
  }
  function updateEditButtons(){
    const hasSelection = selectedWallIds.size>0;
    document.getElementById('copyBtn').disabled = !hasSelection;
    document.getElementById('duplicateBtn').disabled = !hasSelection;
    document.getElementById('pasteBtn').disabled = !clipboardWalls;
  }
  function selectWalls(ids, additive=false){
    if(!additive) selectedWallIds.clear();
    ids.forEach(id=>selectedWallIds.add(id));
    updateEditButtons(); draw2d();
  }
  function copySelection(){
    const picked = walls.filter(w=>selectedWallIds.has(w.id));
    if(!picked.length) return;
    const ids = new Set(); picked.forEach(w=>{ids.add(w.a); ids.add(w.b);});
    const points = [...ids].map(id=>vertexById(id)).filter(Boolean);
    const minX=Math.min(...points.map(v=>v.x)), minY=Math.min(...points.map(v=>v.y));
    clipboardWalls = { vertices:points.map(v=>({id:v.id,x:v.x-minX,y:v.y-minY})), walls:JSON.parse(JSON.stringify(picked)), minX, minY };
    pasteCount=0; updateEditButtons();
  }
  function pasteSelection(){
    if(!clipboardWalls) return;
    pushHistory();
    const offset = 0.5 + pasteCount*0.5;
    const map = new Map();
    clipboardWalls.vertices.forEach(v=>{ const n={id:nextId++,x:v.x+clipboardWalls.minX+offset,y:v.y+clipboardWalls.minY+offset}; vertices.push(n); map.set(v.id,n.id); });
    const added=[];
    clipboardWalls.walls.forEach(w=>{ const n={...JSON.parse(JSON.stringify(w)),id:nextId++,a:map.get(w.a),b:map.get(w.b)}; walls.push(n); added.push(n.id); });
    pasteCount++; selectWalls(added); rebuildAndSave();
  }
  function duplicateSelection(){ copySelection(); pasteSelection(); }
  function undo(){
    if(undoStack.length===0) return;
    redoStack.push(snapshotState());
    restoreState(undoStack.pop());
    chainStart = null;
    updateUndoRedoButtons();
    updateEditButtons();
    rebuildAndSave();
  }
  function redo(){
    if(redoStack.length===0) return;
    undoStack.push(snapshotState());
    restoreState(redoStack.pop());
    chainStart = null;
    updateUndoRedoButtons();
    updateEditButtons();
    rebuildAndSave();
  }

  /* ---------------------------------------------------------------
     2D CANVAS — VIEW TRANSFORM
  --------------------------------------------------------------- */
  const canvas2d = document.getElementById('canvas2d');
  const ctx = canvas2d.getContext('2d');

  function resizeCanvas2d(){
    const rect = canvas2d.parentElement.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    canvas2d.width = Math.max(1, Math.floor(rect.width*dpr));
    canvas2d.height = Math.max(1, Math.floor(rect.height*dpr));
    ctx.setTransform(dpr,0,0,dpr,0,0);
    draw2d();
  }

  function worldToScreen(p){
    const rect = canvas2d.getBoundingClientRect();
    return {
      x: rect.width/2 + view2d.panX + p.x*view2d.scale,
      y: rect.height/2 + view2d.panY + p.y*view2d.scale
    };
  }
  function screenToWorld(sx, sy){
    const rect = canvas2d.getBoundingClientRect();
    return {
      x: (sx - rect.width/2 - view2d.panX)/view2d.scale,
      y: (sy - rect.height/2 - view2d.panY)/view2d.scale
    };
  }

  function draw2d(){
    const rect = canvas2d.getBoundingClientRect();
    const w = rect.width, h = rect.height;
    ctx.clearRect(0,0,w,h);

    // grid
    const spacing = gridSize*view2d.scale;
    if(spacing > 4){
      const originX = w/2 + view2d.panX;
      const originY = h/2 + view2d.panY;
      const majorEvery = 4;
      let idx0 = Math.floor((-originX)/spacing);
      let idx1 = Math.ceil((w-originX)/spacing);
      for(let i=idx0; i<=idx1; i++){
        const x = originX + i*spacing;
        ctx.strokeStyle = (i%majorEvery===0) ? 'rgba(255,255,255,0.16)' : 'rgba(255,255,255,0.055)';
        ctx.lineWidth = (i%majorEvery===0) ? 1 : 1;
        ctx.beginPath(); ctx.moveTo(x,0); ctx.lineTo(x,h); ctx.stroke();
      }
      let jdx0 = Math.floor((-originY)/spacing);
      let jdx1 = Math.ceil((h-originY)/spacing);
      for(let j=jdx0; j<=jdx1; j++){
        const y = originY + j*spacing;
        ctx.strokeStyle = (j%majorEvery===0) ? 'rgba(255,255,255,0.16)' : 'rgba(255,255,255,0.055)';
        ctx.beginPath(); ctx.moveTo(0,y); ctx.lineTo(w,y); ctx.stroke();
      }
    }

    // walls — filled polygons, extended at shared corners so outer corners close up
    const deg2d = computeVertexDegrees();
    walls.forEach(wall=>{
      const fp = wallFootprint(wall, deg2d);
      if(!fp) return;
      const pts = [fp.p0,fp.p1,fp.p2,fp.p3].map(worldToScreen);
      const isHover = wall.id === hoverWallId;
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for(let i=1;i<pts.length;i++) ctx.lineTo(pts[i].x, pts[i].y);
      ctx.closePath();
      const selected = selectedWallIds.has(wall.id);
      ctx.fillStyle = isHover ? (tool==='delete' ? '#e8746a' : '#7fd1e0') : (selected ? '#e8a13c' : '#f4f7fb');
      ctx.fill();
      // opening markers: a dark gap with an amber edge in plan view
      (wall.openings||[]).forEach(opening=>{
        const a=vertexById(wall.a), b=vertexById(wall.b); if(!a||!b) return;
        const len=dist(a,b); if(!len) return;
        const center=Math.max(0,Math.min(1,opening.center||0.5));
        const half=(opening.width||0.9)/(2*len);
        const q0={x:a.x+(b.x-a.x)*(center-half),y:a.y+(b.y-a.y)*(center-half)};
        const q1={x:a.x+(b.x-a.x)*(center+half),y:a.y+(b.y-a.y)*(center+half)};
        const s0=worldToScreen(q0), s1=worldToScreen(q1);
        ctx.strokeStyle='#0d2743'; ctx.lineWidth=Math.max(4,wallThickness*view2d.scale+2);
        ctx.beginPath(); ctx.moveTo(s0.x,s0.y); ctx.lineTo(s1.x,s1.y); ctx.stroke();
        ctx.strokeStyle='#e8a13c'; ctx.lineWidth=1;
        ctx.beginPath(); ctx.moveTo(s0.x,s0.y); ctx.lineTo(s1.x,s1.y); ctx.stroke();
      });
    });

    // preview chain segment
    if(tool==='wall' && chainStart!==null){
      const sa = worldToScreen(chainStart);
      const snapped = snapPoint(mouseWorld);
      const sb = worldToScreen(snapped);
      ctx.setLineDash([6,5]);
      ctx.strokeStyle = '#e8a13c';
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(sa.x,sa.y); ctx.lineTo(sb.x,sb.y); ctx.stroke();
      ctx.setLineDash([]);
      const len = dist(chainStart, snapped);
      ctx.fillStyle = '#e8a13c';
      ctx.font = '11px IBM Plex Mono, monospace';
      ctx.fillText(len.toFixed(2)+' m', (sa.x+sb.x)/2 + 8, (sa.y+sb.y)/2 - 8);
    }

    // vertices
    vertices.forEach(v=>{
      const sp = worldToScreen(v);
      const isHover = v.id===hoverVertexId;
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, isHover?6:3.5, 0, Math.PI*2);
      ctx.fillStyle = isHover ? '#e8a13c' : '#f4f7fb';
      ctx.fill();
    });

    // scale bar + compass (screen space, fixed corner)
    drawScaleBar(w,h);

    document.getElementById('emptyHint2d').style.display = (walls.length===0 && chainStart===null) ? 'flex' : 'none';
  }

  function drawScaleBar(w,h){
    const barMeters = gridSize*4;
    const barPx = barMeters*view2d.scale;
    const x0 = 16, y0 = h-22;
    ctx.strokeStyle = 'rgba(255,255,255,0.55)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(x0,y0); ctx.lineTo(x0+barPx,y0);
    ctx.moveTo(x0,y0-4); ctx.lineTo(x0,y0+4);
    ctx.moveTo(x0+barPx,y0-4); ctx.lineTo(x0+barPx,y0+4);
    ctx.stroke();
    ctx.fillStyle = 'rgba(255,255,255,0.55)';
    ctx.font = '10px IBM Plex Mono, monospace';
    ctx.fillText(barMeters+' m', x0, y0-8);

    // compass rose
    const cx = w-32, cy = 32;
    ctx.strokeStyle = 'rgba(255,255,255,0.4)';
    ctx.beginPath(); ctx.arc(cx,cy,14,0,Math.PI*2); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(cx,cy-14); ctx.lineTo(cx,cy+14); ctx.moveTo(cx-14,cy); ctx.lineTo(cx+14,cy); ctx.stroke();
    ctx.fillStyle = 'rgba(255,255,255,0.55)';
    ctx.font = '9px IBM Plex Mono, monospace';
    ctx.fillText('N', cx-3, cy-18);
  }

  /* ---------------------------------------------------------------
     2D INTERACTION
  --------------------------------------------------------------- */
  function setTool(t){
    tool = t;
    chainStart = null;
    document.querySelectorAll('.tool-btn').forEach(b=>b.classList.toggle('active', b.dataset.tool===t));
    canvas2d.classList.remove('tool-move','tool-delete','tool-select','tool-cut');
    if(t==='move') canvas2d.classList.add('tool-move');
    if(t==='delete') canvas2d.classList.add('tool-delete');
    if(t==='select') canvas2d.classList.add('tool-select');
    if(t==='cut') canvas2d.classList.add('tool-cut');
    document.querySelector('#statMode b').textContent = t;
    draw2d();
  }
  document.querySelectorAll('.tool-btn').forEach(btn=>{
    btn.addEventListener('click', ()=> setTool(btn.dataset.tool));
  });
  document.getElementById('undoBtn').addEventListener('click', undo);
  document.getElementById('redoBtn').addEventListener('click', redo);
  document.getElementById('selectAllBtn').addEventListener('click', ()=>selectWalls(walls.map(w=>w.id)));
  document.getElementById('copyBtn').addEventListener('click', copySelection);
  document.getElementById('pasteBtn').addEventListener('click', pasteSelection);
  document.getElementById('duplicateBtn').addEventListener('click', duplicateSelection);

  window.addEventListener('keydown', (e)=>{
    const mod = e.ctrlKey || e.metaKey;
    if(mod && (e.key==='z' || e.key==='Z')){
      e.preventDefault();
      if(e.shiftKey) redo(); else undo();
      return;
    }
    if(mod && (e.key==='y' || e.key==='Y')){
      e.preventDefault();
      redo();
      return;
    }
    if(mod && (e.key==='c' || e.key==='C')){ e.preventDefault(); copySelection(); return; }
    if(mod && (e.key==='v' || e.key==='V')){ e.preventDefault(); pasteSelection(); return; }
    if(mod && (e.key==='d' || e.key==='D')){ e.preventDefault(); duplicateSelection(); return; }
    if(mod && (e.key==='a' || e.key==='A')){ e.preventDefault(); selectWalls(walls.map(w=>w.id)); return; }
    if(e.target.tagName==='INPUT' || e.target.tagName==='SELECT') return;
    if(e.key==='w' || e.key==='W') setTool('wall');
    if(e.key==='m' || e.key==='M') setTool('move');
    if(e.key==='e' || e.key==='E') setTool('delete');
    if(e.key==='s' || e.key==='S') setTool('select');
    if(e.key==='c' || e.key==='C') setTool('cut');
    if((e.key==='Delete' || e.key==='Backspace') && selectedWallIds.size){
      pushHistory(); walls=walls.filter(w=>!selectedWallIds.has(w.id)); selectedWallIds.clear(); pruneOrphanVertices(); rebuildAndSave(); updateEditButtons();
    }
    if(e.key==='Escape'){ chainStart=null; draw2d(); }
  });

  function screenPosFromEvent(e){
    const rect = canvas2d.getBoundingClientRect();
    return { x: e.clientX-rect.left, y: e.clientY-rect.top };
  }

  function findWallNearScreen(sp, thresholdPx){
    let best=null, bestD=thresholdPx;
    walls.forEach(wall=>{
      const a=vertexById(wall.a), b=vertexById(wall.b);
      if(!a||!b) return;
      const sa=worldToScreen(a), sb=worldToScreen(b);
      const d = pointSegDist(sp, sa, sb);
      if(d<bestD){ bestD=d; best=wall; }
    });
    return best;
  }
  function pointSegDist(p,a,b){
    const dx=b.x-a.x, dy=b.y-a.y;
    const len2 = dx*dx+dy*dy;
    let t = len2>0 ? ((p.x-a.x)*dx+(p.y-a.y)*dy)/len2 : 0;
    t = Math.max(0,Math.min(1,t));
    const cx=a.x+t*dx, cy=a.y+t*dy;
    return Math.hypot(p.x-cx,p.y-cy);
  }
  function cutSettings(){
    return { width:parseFloat(document.getElementById('cutWidth').value), height:parseFloat(document.getElementById('cutHeight').value), sill:parseFloat(document.getElementById('cutSill').value) };
  }
  function addOpening(wall, worldPoint){
    const a=vertexById(wall.a), b=vertexById(wall.b); if(!a||!b) return;
    const dx=b.x-a.x, dy=b.y-a.y, len2=dx*dx+dy*dy;
    const center=Math.max(0,Math.min(1,((worldPoint.x-a.x)*dx+(worldPoint.y-a.y)*dy)/len2));
    const settings=cutSettings(), len=Math.sqrt(len2);
    if(settings.width>=len-0.1){ alert('That opening is too wide for this wall.'); return; }
    const half=settings.width/(2*len);
    if(center-half<0.03 || center+half>0.97){ alert('Keep the opening clear of the wall ends.'); return; }
    const overlap=(wall.openings||[]).some(o=>Math.abs((o.center||.5)-center) < ((o.width||.9)+settings.width)/(2*len)+0.03);
    if(overlap){ alert('That opening overlaps an existing cut.'); return; }
    pushHistory();
    wall.openings = wall.openings || [];
    wall.openings.push({id:nextId++, center, ...settings});
    rebuildAndSave();
  }

  canvas2d.addEventListener('pointerdown', (e)=>{
    if(e.button===1 || (e.button===0 && e.altKey)){
      isPanning = true;
      panStart = { x:e.clientX, y:e.clientY, panX:view2d.panX, panY:view2d.panY };
      return;
    }
    if(e.button!==0) return;
    const sp = screenPosFromEvent(e);
    const wp = screenToWorld(sp.x, sp.y);

    if(tool==='wall'){
      const snapped = snapPoint(wp);
      if(chainStart===null){
        const existing = findVertexNearWorld(snapped, Math.max(gridSize*0.6,0.12));
        chainStart = existing ? { id: existing.id, x: existing.x, y: existing.y } : { id: null, x: snapped.x, y: snapped.y };
      } else {
        const snapThreshold = Math.max(gridSize*0.6, 0.12);
        const nearEnd = findVertexNearWorld(snapped, snapThreshold);
        const sameAsStart = chainStart.id!==null
          ? (nearEnd && nearEnd.id===chainStart.id)
          : (dist(chainStart, snapped) < snapThreshold);
        if(!sameAsStart){
          pushHistory();
          const startVertex = chainStart.id!==null ? vertexById(chainStart.id) : getOrCreateVertex(chainStart);
          const endVertex = getOrCreateVertex(snapped);
          addWall(startVertex.id, endVertex.id);
          chainStart = { id: endVertex.id, x: endVertex.x, y: endVertex.y };
          rebuildAndSave();
        }
      }
    } else if(tool==='move'){
      const nearWorld = findVertexNearWorld(wp, 20/view2d.scale);
      if(nearWorld){
        pushHistory();
        dragVertexId = nearWorld.id;
        canvas2d.setPointerCapture(e.pointerId);
      }
    } else if(tool==='delete'){
      const w = findWallNearScreen(sp, 10);
      if(w){
        pushHistory();
        walls = walls.filter(x=>x.id!==w.id);
        selectedWallIds.delete(w.id);
        pruneOrphanVertices();
        rebuildAndSave();
        updateEditButtons();
      }
    } else if(tool==='select'){
      const w=findWallNearScreen(sp, 10);
      if(w){
        if(e.ctrlKey||e.metaKey){ if(selectedWallIds.has(w.id)) selectedWallIds.delete(w.id); else selectedWallIds.add(w.id); updateEditButtons(); draw2d(); }
        else selectWalls([w.id]);
      } else selectWalls([]);
    } else if(tool==='cut'){
      const w=findWallNearScreen(sp, 12);
      if(w) addOpening(w, wp);
    }
    draw2d();
  });

  canvas2d.addEventListener('pointermove', (e)=>{
    const sp = screenPosFromEvent(e);
    mouseWorld = screenToWorld(sp.x, sp.y);
    document.getElementById('statCursor').textContent = mouseWorld.x.toFixed(2)+', '+mouseWorld.y.toFixed(2)+' m';

    if(isPanning && panStart){
      view2d.panX = panStart.panX + (e.clientX-panStart.x);
      view2d.panY = panStart.panY + (e.clientY-panStart.y);
      draw2d();
      return;
    }
    if(dragVertexId!==null){
      const v = vertexById(dragVertexId);
      if(v){
        const snapped = snapPoint(mouseWorld);
        v.x = snapped.x; v.y = snapped.y;
      }
      draw2d();
      return;
    }
    if(tool==='move'){
      const near = findVertexNearWorld(mouseWorld, 20/view2d.scale);
      hoverVertexId = near ? near.id : null;
    } else if(tool==='delete' || tool==='select' || tool==='cut'){
      const w = findWallNearScreen(sp, 10);
      hoverWallId = w ? w.id : null;
    } else {
      hoverVertexId = null; hoverWallId = null;
    }
    draw2d();
  });

  window.addEventListener('pointerup', (e)=>{
    if(isPanning){ isPanning=false; panStart=null; }
    if(dragVertexId!==null){
      dragVertexId = null;
      if(undoStack.length && undoStack[undoStack.length-1]===snapshotState()){
        undoStack.pop(); updateUndoRedoButtons();
      }
      rebuildAndSave();
    }
  });

  canvas2d.addEventListener('contextmenu', (e)=>{
    e.preventDefault();
    const sp=screenPosFromEvent(e), w=findWallNearScreen(sp, 12);
    if(w){
      selectWalls([w.id]);
      const menu=document.getElementById('wallMenu');
      menu.hidden=false; menu.style.left=sp.x+'px'; menu.style.top=sp.y+'px'; menu.dataset.wallId=w.id;
    } else if(tool==='wall'){ chainStart=null; draw2d(); }
  });
  document.addEventListener('pointerdown', e=>{ if(!document.getElementById('wallMenu').contains(e.target)) document.getElementById('wallMenu').hidden=true; });
  document.getElementById('wallMenu').addEventListener('click', e=>{
    const action=e.target.dataset.menuAction, id=parseInt(e.currentTarget.dataset.wallId,10), wall=walls.find(w=>w.id===id);
    e.currentTarget.hidden=true; if(!action||!wall) return;
    if(action==='select') selectWalls([id]);
    if(action==='copy'){ selectWalls([id]); copySelection(); }
    if(action==='cut'){ setTool('cut'); const a=vertexById(wall.a),b=vertexById(wall.b); addOpening(wall,{x:(a.x+b.x)/2,y:(a.y+b.y)/2}); }
    if(action==='delete'){ pushHistory(); walls=walls.filter(w=>w.id!==id); selectedWallIds.delete(id); pruneOrphanVertices(); rebuildAndSave(); updateEditButtons(); }
  });

  canvas2d.addEventListener('wheel', (e)=>{
    e.preventDefault();
    const rect = canvas2d.getBoundingClientRect();
    const mx = e.clientX-rect.left, my = e.clientY-rect.top;
    const before = screenToWorld(mx,my);
    const factor = Math.exp(-e.deltaY*0.001);
    view2d.scale = Math.min(300, Math.max(12, view2d.scale*factor));
    const after = screenToWorld(mx,my);
    view2d.panX += (after.x-before.x)*view2d.scale;
    view2d.panY += (after.y-before.y)*view2d.scale;
    draw2d();
  }, {passive:false});

  document.getElementById('fitBtn').addEventListener('click', ()=>{
    if(vertices.length===0){ view2d = {scale:60, panX:0, panY:0}; draw2d(); return; }
    let minX=Infinity,maxX=-Infinity,minY=Infinity,maxY=-Infinity;
    vertices.forEach(v=>{ minX=Math.min(minX,v.x); maxX=Math.max(maxX,v.x); minY=Math.min(minY,v.y); maxY=Math.max(maxY,v.y); });
    const cx=(minX+maxX)/2, cy=(minY+maxY)/2;
    const rect = canvas2d.getBoundingClientRect();
    const spanX = Math.max(1,maxX-minX)+2, spanY = Math.max(1,maxY-minY)+2;
    const scale = Math.min(rect.width/spanX, rect.height/spanY, 200);
    view2d.scale = Math.max(12,scale);
    view2d.panX = -cx*view2d.scale;
    view2d.panY = -cy*view2d.scale;
    draw2d();
  });

  document.getElementById('clearBtn').addEventListener('click', ()=>{
    if(walls.length===0 && vertices.length===0) return;
    if(!confirm('Clear the entire floor plan?')) return;
    pushHistory();
    vertices=[]; walls=[]; chainStart=null;
    selectedWallIds.clear(); updateEditButtons();
    rebuildAndSave();
    draw2d();
  });

  document.getElementById('exportBtn').addEventListener('click', ()=>{
    const blob = new Blob([serialize()], {type:'application/json'});
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = 'floorplan.json';
    a.click();
    URL.revokeObjectURL(url);
  });
  document.getElementById('importBtn').addEventListener('click', ()=> document.getElementById('importFile').click());
  document.getElementById('importFile').addEventListener('change', (e)=>{
    const file = e.target.files[0];
    if(!file) return;
    const reader = new FileReader();
    reader.onload = ()=>{
      try{
        const data = JSON.parse(reader.result);
        pushHistory();
        applyLoaded(data);
        chainStart=null;
        updateEditButtons();
        rebuildAndSave();
        draw2d();
      }catch(err){ alert('Could not read that file — is it a plan exported from here?'); }
    };
    reader.readAsText(file);
    e.target.value='';
  });

  // settings
  const thicknessInput = document.getElementById('thickness');
  const heightInput = document.getElementById('height');
  thicknessInput.addEventListener('input', ()=>{
    wallThickness = thicknessInput.value/100;
    document.getElementById('thicknessVal').textContent = thicknessInput.value+' cm';
    draw2d(); rebuild3d(); autosave();
  });
  heightInput.addEventListener('input', ()=>{
    wallHeight = parseFloat(heightInput.value);
    document.getElementById('heightVal').textContent = wallHeight.toFixed(1)+' m';
    rebuild3d(); autosave();
  });
  document.getElementById('snapToggle').addEventListener('change', (e)=>{ snapEnabled = e.target.checked; });
  document.getElementById('gridSize').addEventListener('change', (e)=>{ gridSize = parseFloat(e.target.value); draw2d(); });
  ['cutWidth','cutHeight','cutSill'].forEach(id=>document.getElementById(id).addEventListener('input', e=>{
    document.getElementById(id+'Val').textContent=parseFloat(e.target.value).toFixed(1)+' m';
  }));
  document.getElementById('cutPreset').addEventListener('change', e=>{
    const values=e.target.value==='door'?{cutWidth:.9,cutHeight:2.1,cutSill:0}:e.target.value==='window'?{cutWidth:1.2,cutHeight:1.2,cutSill:.9}:null;
    if(!values) return;
    Object.entries(values).forEach(([id,value])=>{ document.getElementById(id).value=value; document.getElementById(id+'Val').textContent=value.toFixed(1)+' m'; });
  });

  function rebuildAndSave(){
    document.getElementById('statWalls').textContent = walls.length;
    rebuild3d();
    autosave();
    draw2d();
  }

  /* ---------------------------------------------------------------
     MOBILE NAV
  --------------------------------------------------------------- */
  document.getElementById('menuBtn').addEventListener('click', ()=>{
    document.getElementById('sidebar').classList.toggle('open');
  });
  document.querySelectorAll('.mobile-tabs button').forEach(btn=>{
    btn.addEventListener('click', ()=>{
      document.querySelectorAll('.mobile-tabs button').forEach(b=>b.classList.remove('active'));
      btn.classList.add('active');
      document.getElementById('p2d').classList.toggle('hidden-mobile', btn.dataset.panel!=='p2d');
      document.getElementById('p3d').classList.toggle('hidden-mobile', btn.dataset.panel!=='p3d');
      resizeCanvas2d();
    });
  });

  /* ===================================================================
     3D — WEBGPU
  =================================================================== */
  const canvas3d = document.getElementById('canvas3d');
  const gpuFallback = document.getElementById('gpuFallback');
  const emptyHint3d = document.getElementById('emptyHint3d');

  const cam3d = { yaw: 0.7, pitch: 0.55, dist: 14, target: [0,0.9,0], initialized:false };
  let rotating=false, lastPX=0, lastPY=0, dragMode3d='rotate';

  let sunAzimuth = 135;  // degrees, 0-359, compass direction the light comes from
  let sunAltitude = 55;  // degrees above horizon

  document.getElementById('sunAz').addEventListener('input', (e)=>{
    sunAzimuth = parseFloat(e.target.value);
    document.getElementById('sunAzVal').textContent = Math.round(sunAzimuth)+'°';
  });
  document.getElementById('sunAlt').addEventListener('input', (e)=>{
    sunAltitude = parseFloat(e.target.value);
    document.getElementById('sunAltVal').textContent = Math.round(sunAltitude)+'°';
  });
  function currentLightDir(){
    const az = sunAzimuth*Math.PI/180, alt = sunAltitude*Math.PI/180;
    return [Math.cos(alt)*Math.sin(az), Math.sin(alt), Math.cos(alt)*Math.cos(az)];
  }

  canvas3d.addEventListener('pointerdown', (e)=>{
    rotating = true;
    dragMode3d = (e.ctrlKey || e.metaKey) ? 'pan' : 'rotate';
    canvas3d.style.cursor = dragMode3d==='pan' ? 'move' : 'grabbing';
    lastPX=e.clientX; lastPY=e.clientY;
    canvas3d.setPointerCapture(e.pointerId);
  });
  canvas3d.addEventListener('pointermove', (e)=>{
    if(!rotating) return;
    const dx = e.clientX-lastPX, dy = e.clientY-lastPY;
    lastPX=e.clientX; lastPY=e.clientY;
    if(dragMode3d==='pan'){
      const eye = eyeFromCam(cam3d);
      const forward = vec3Norm(vec3Sub(cam3d.target, eye));
      const right = vec3Norm(vec3Cross(forward, [0,1,0]));
      const camUp = vec3Cross(right, forward);
      const panSpeed = cam3d.dist*0.0018;
      for(let i=0;i<3;i++){
        cam3d.target[i] -= right[i]*dx*panSpeed - camUp[i]*dy*panSpeed;
      }
    } else {
      cam3d.yaw += dx*0.008;
      cam3d.pitch = Math.max(0.08, Math.min(1.45, cam3d.pitch - dy*0.008));
    }
  });
  window.addEventListener('pointerup', ()=>{ rotating=false; canvas3d.style.cursor='grab'; });
  canvas3d.addEventListener('wheel', (e)=>{
    e.preventDefault();
    cam3d.dist = Math.max(2.5, Math.min(60, cam3d.dist + e.deltaY*0.02));
  }, {passive:false});

  document.getElementById('fit3dBtn').addEventListener('click', ()=>{
    cam3d.yaw=0.7; cam3d.pitch=0.55;
    fitCamera3d(true);
  });

  function fitCamera3d(force){
    if(vertices.length===0) return;
    let minX=Infinity,maxX=-Infinity,minZ=Infinity,maxZ=-Infinity;
    vertices.forEach(v=>{ minX=Math.min(minX,v.x); maxX=Math.max(maxX,v.x); minZ=Math.min(minZ,v.y); maxZ=Math.max(maxZ,v.y); });
    const cx=(minX+maxX)/2, cz=(minZ+maxZ)/2;
    const span = Math.max(maxX-minX, maxZ-minZ, 2);
    if(force || !cam3d.initialized){
      cam3d.target = [cx, wallHeight*0.45, cz];
      cam3d.dist = span*1.6 + 4;
      cam3d.initialized = true;
    }
  }

  // ---- matrix helpers (column-major Float32Array16) ----
  function mat4Identity(){ return new Float32Array([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]); }
  function mat4Multiply(a,b){
    const out = new Float32Array(16);
    for(let c=0;c<4;c++){
      for(let r=0;r<4;r++){
        let sum=0;
        for(let k=0;k<4;k++) sum += a[k*4+r]*b[c*4+k];
        out[c*4+r]=sum;
      }
    }
    return out;
  }
  function mat4Perspective(fovy, aspect, near, far){
    const f = 1/Math.tan(fovy/2);
    const nf = 1/(near-far);
    const out = new Float32Array(16);
    out[0]=f/aspect; out[5]=f; out[10]=(far+near)*nf; out[11]=-1;
    out[14]=2*far*near*nf;
    return out;
  }
  function vec3Sub(a,b){ return [a[0]-b[0],a[1]-b[1],a[2]-b[2]]; }
  function vec3Cross(a,b){ return [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]]; }
  function vec3Norm(a){ const l=Math.hypot(a[0],a[1],a[2])||1; return [a[0]/l,a[1]/l,a[2]/l]; }
  function vec3Dot(a,b){ return a[0]*b[0]+a[1]*b[1]+a[2]*b[2]; }
  function eyeFromCam(cam){
    return [
      cam.target[0] + cam.dist*Math.sin(cam.yaw)*Math.cos(cam.pitch),
      cam.target[1] + cam.dist*Math.sin(cam.pitch),
      cam.target[2] + cam.dist*Math.cos(cam.yaw)*Math.cos(cam.pitch)
    ];
  }
  function mat4LookAt(eye, target, up){
    const z = vec3Norm(vec3Sub(eye,target));
    const x = vec3Norm(vec3Cross(up,z));
    const y = vec3Cross(z,x);
    const out = new Float32Array(16);
    out[0]=x[0]; out[1]=y[0]; out[2]=z[0]; out[3]=0;
    out[4]=x[1]; out[5]=y[1]; out[6]=z[1]; out[7]=0;
    out[8]=x[2]; out[9]=y[2]; out[10]=z[2]; out[11]=0;
    out[12]=-vec3Dot(x,eye); out[13]=-vec3Dot(y,eye); out[14]=-vec3Dot(z,eye); out[15]=1;
    return out;
  }

  // ---- geometry builder ----
  const WALL_COLOR = [0.86,0.81,0.72];
  const FLOOR_COLOR = [0.55,0.62,0.70];

  function pushQuad(arr, p0,p1,p2,p3, n, c){
    function pv(p){ arr.push(p[0],p[1],p[2], n[0],n[1],n[2], c[0],c[1],c[2]); }
    pv(p0); pv(p1); pv(p2);
    pv(p0); pv(p2); pv(p3);
  }
  function pushWallBlock(arr, fp, t0, t1, y0, y1){
    if(t1-t0<1e-5 || y1-y0<1e-5) return;
    const at=t=>({x:fp.a.x+(fp.b.x-fp.a.x)*t,y:fp.a.y+(fp.b.y-fp.a.y)*t});
    const a=at(t0), b=at(t1), half=wallThickness/2;
    const p0=[a.x+fp.px,y0,a.y+fp.pz], p1=[a.x-fp.px,y0,a.y-fp.pz], p2=[b.x-fp.px,y0,b.y-fp.pz], p3=[b.x+fp.px,y0,b.y+fp.pz];
    const p4=[p0[0],y1,p0[2]], p5=[p1[0],y1,p1[2]], p6=[p2[0],y1,p2[2]], p7=[p3[0],y1,p3[2]];
    pushQuad(arr,p3,p2,p1,p0,[0,-1,0],WALL_COLOR); pushQuad(arr,p4,p5,p6,p7,[0,1,0],WALL_COLOR);
    pushQuad(arr,p0,p3,p7,p4,[fp.px/half,0,fp.pz/half],WALL_COLOR); pushQuad(arr,p2,p1,p5,p6,[-fp.px/half,0,-fp.pz/half],WALL_COLOR);
    pushQuad(arr,p1,p0,p4,p5,[-fp.ux,0,-fp.uz],WALL_COLOR); pushQuad(arr,p3,p2,p6,p7,[fp.ux,0,fp.uz],WALL_COLOR);
  }

  function buildGeometry(){
    const arr = [];
    const deg = computeVertexDegrees();
    walls.forEach(wall=>{
      const fp = wallFootprint(wall, deg);
      if(!fp) return;
      const h = wallHeight;
      const rawA=vertexById(wall.a), rawB=vertexById(wall.b), rawLen=dist(rawA,rawB), fpLen=dist(fp.a,fp.b);
      const start=dist(fp.a,rawA)/fpLen;
      const holes=(wall.openings||[]).map(o=>({t0:Math.max(0,start+(o.center||.5)*rawLen/fpLen-(o.width||.9)/(2*fpLen)),t1:Math.min(1,start+(o.center||.5)*rawLen/fpLen+(o.width||.9)/(2*fpLen)),y0:Math.max(0,o.sill||0),y1:Math.min(h,(o.sill||0)+(o.height||2.1))})).sort((a,b)=>a.t0-b.t0);
      if(!holes.length){ pushWallBlock(arr,fp,0,1,0,h); return; }
      let cursor=0;
      holes.forEach(hole=>{ pushWallBlock(arr,fp,cursor,hole.t0,0,h); pushWallBlock(arr,fp,hole.t0,hole.t1,0,hole.y0); pushWallBlock(arr,fp,hole.t0,hole.t1,hole.y1,h); cursor=hole.t1; });
      pushWallBlock(arr,fp,cursor,1,0,h);
    });

    if(vertices.length>0){
      let minX=Infinity,maxX=-Infinity,minZ=Infinity,maxZ=-Infinity;
      vertices.forEach(v=>{ minX=Math.min(minX,v.x); maxX=Math.max(maxX,v.x); minZ=Math.min(minZ,v.y); maxZ=Math.max(maxZ,v.y); });
      const margin = 1.5;
      minX-=margin; maxX+=margin; minZ-=margin; maxZ+=margin;
      const y=-0.015;
      pushQuad(arr,
        [minX,y,minZ],[maxX,y,minZ],[maxX,y,maxZ],[minX,y,maxZ],
        [0,1,0], FLOOR_COLOR);
    }
    return new Float32Array(arr);
  }

  // ---- WebGPU init ----
  let gpu = null; // {device, context, format, pipeline, uniformBuffer, bindGroup, depthTexture}
  let vertexBuffer = null;
  let vertexCount = 0;
  let pendingGeometry = null;

  const shaderCode = `
struct Uniforms {
  mvp : mat4x4<f32>,
  lightDir : vec4<f32>,
};
@group(0) @binding(0) var<uniform> u : Uniforms;

struct VSOut {
  @builtin(position) pos : vec4<f32>,
  @location(0) normal : vec3<f32>,
  @location(1) color : vec3<f32>,
};

@vertex
fn vs(@location(0) position: vec3<f32>, @location(1) normal: vec3<f32>, @location(2) color: vec3<f32>) -> VSOut {
  var out: VSOut;
  out.pos = u.mvp * vec4<f32>(position, 1.0);
  out.normal = normal;
  out.color = color;
  return out;
}

@fragment
fn fs(in: VSOut) -> @location(0) vec4<f32> {
  let n = normalize(in.normal);
  let l = normalize(u.lightDir.xyz);
  let diff = max(dot(n, l), 0.0);
  let ambient = 0.4;
  let lit = in.color * (ambient + diff * 0.7);
  return vec4<f32>(lit, 1.0);
}
`;

  async function initGPU(){
    if(!navigator.gpu){
      gpuFallback.style.display='flex';
      return false;
    }
    try{
      const adapter = await navigator.gpu.requestAdapter();
      if(!adapter) throw new Error('no adapter');
      const device = await adapter.requestDevice();
      const context = canvas3d.getContext('webgpu');
      const format = navigator.gpu.getPreferredCanvasFormat();
      context.configure({ device, format, alphaMode:'opaque' });

      const shaderModule = device.createShaderModule({ code: shaderCode });
      const pipeline = device.createRenderPipeline({
        layout: 'auto',
        vertex: {
          module: shaderModule, entryPoint:'vs',
          buffers: [{
            arrayStride: 36,
            attributes: [
              {shaderLocation:0, offset:0, format:'float32x3'},
              {shaderLocation:1, offset:12, format:'float32x3'},
              {shaderLocation:2, offset:24, format:'float32x3'},
            ]
          }]
        },
        fragment: { module: shaderModule, entryPoint:'fs', targets:[{format}] },
        primitive: { topology:'triangle-list', cullMode:'none' },
        depthStencil: { format:'depth24plus', depthWriteEnabled:true, depthCompare:'less' }
      });

      const uniformBuffer = device.createBuffer({ size:80, usage: GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST });
      const bindGroup = device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [{binding:0, resource:{buffer: uniformBuffer}}]
      });

      gpu = { device, context, format, pipeline, uniformBuffer, bindGroup, depthTexture:null, depthW:0, depthH:0 };
      return true;
    }catch(err){
      console.error(err);
      gpuFallback.style.display='flex';
      return false;
    }
  }

  function uploadGeometry(){
    if(!gpu) return;
    const data = buildGeometry();
    vertexCount = data.length/9;
    if(vertexBuffer) vertexBuffer.destroy();
    if(vertexCount===0){ vertexBuffer=null; return; }
    vertexBuffer = gpu.device.createBuffer({
      size: data.byteLength,
      usage: GPUBufferUsage.VERTEX|GPUBufferUsage.COPY_DST,
      mappedAtCreation:true
    });
    new Float32Array(vertexBuffer.getMappedRange()).set(data);
    vertexBuffer.unmap();
  }

  function rebuild3d(){
    document.getElementById('emptyHint3d').style.display = walls.length===0 ? 'flex' : 'none';
    if(!gpu){ pendingGeometry=true; return; }
    fitCamera3d(false);
    uploadGeometry();
  }

  function ensureDepthTexture(w,h){
    if(gpu.depthTexture && gpu.depthW===w && gpu.depthH===h) return;
    if(gpu.depthTexture) gpu.depthTexture.destroy();
    gpu.depthTexture = gpu.device.createTexture({
      size:[w,h], format:'depth24plus', usage: GPUTextureUsage.RENDER_ATTACHMENT
    });
    gpu.depthW=w; gpu.depthH=h;
  }

  function frame(){
    requestAnimationFrame(frame);
    if(!gpu) return;
    const rect = canvas3d.getBoundingClientRect();
    if(rect.width<2||rect.height<2) return;
    const dpr = window.devicePixelRatio||1;
    const w = Math.max(1,Math.floor(rect.width*dpr)), h = Math.max(1,Math.floor(rect.height*dpr));
    if(canvas3d.width!==w || canvas3d.height!==h){
      canvas3d.width=w; canvas3d.height=h;
    }
    ensureDepthTexture(w,h);

    const eye = eyeFromCam(cam3d);
    const view = mat4LookAt(eye, cam3d.target, [0,1,0]);
    const proj = mat4Perspective(Math.PI/4, w/h, 0.1, 200);
    const mvp = mat4Multiply(proj, view);

    const lightDir = currentLightDir();
    const uniform = new Float32Array(20);
    uniform.set(mvp,0);
    uniform.set([lightDir[0], lightDir[1], lightDir[2], 0], 16);
    gpu.device.queue.writeBuffer(gpu.uniformBuffer, 0, uniform);

    const encoder = gpu.device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments:[{
        view: gpu.context.getCurrentTexture().createView(),
        clearValue: {r:0.80,g:0.85,b:0.88,a:1},
        loadOp:'clear', storeOp:'store'
      }],
      depthStencilAttachment:{
        view: gpu.depthTexture.createView(),
        depthClearValue:1, depthLoadOp:'clear', depthStoreOp:'store'
      }
    });
    if(vertexBuffer && vertexCount>0){
      pass.setPipeline(gpu.pipeline);
      pass.setBindGroup(0, gpu.bindGroup);
      pass.setVertexBuffer(0, vertexBuffer);
      pass.draw(vertexCount);
    }
    pass.end();
    gpu.device.queue.submit([encoder.finish()]);
  }

  /* ---------------------------------------------------------------
     BOOT
  --------------------------------------------------------------- */
  async function boot(){
    await loadSaved();
    updateEditButtons();
    document.getElementById('statWalls').textContent = walls.length;
    resizeCanvas2d();
    window.addEventListener('resize', resizeCanvas2d);

    const ok = await initGPU();
    if(ok){
      document.getElementById('gpuLabel').textContent = 'WebGPU · live';
      fitCamera3d(true);
      uploadGeometry();
      requestAnimationFrame(frame);
    } else {
      document.getElementById('gpuLabel').textContent = 'WebGPU unavailable';
      emptyHint3d.style.display = 'none';
    }
    draw2d();
  }
  boot();

})();
