import * as THREE from 'three';
import { PointerLockControls } from 'three/addons/controls/PointerLockControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { EffectComposer, EffectPass, RenderPass, BloomEffect, NoiseEffect, VignetteEffect, NormalPass, SSAOEffect, ToneMappingEffect, ToneMappingMode, BlendFunction } from 'postprocessing';
import RAPIER from '@dimforge/rapier3d-compat';
import * as YUKA from 'yuka';
import './styles.css';

const $ = (id) => document.getElementById(id);
const MAP = [
  '#####.#####',
  '#.........#',
  '#.###.##..#',
  '#.#.....#.#',
  '#.#.....#.#',
  '#.........#',
  '#.###.##..#',
  '#...#.....#',
  '#...#.....#',
  '#.........#',
  '###########',
];
const ROWS = MAP.length, COLS = MAP[0].length, CELL = 5.25, WALL_H = 3.5, WALL_T = 0.28, EXIT_COL = 5;
const EXIT_Z = -((ROWS - 1) / 2) * CELL - CELL / 2;
const walkable = new Set();
for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) if (MAP[r][c] === '.') walkable.add(r + ',' + c);
const mat = (color, roughness = 0.9, metalness = 0) => new THREE.MeshStandardMaterial({ color, roughness, metalness });
const M = {
  floor: mat(0x323337, 0.97), wall: mat(0x414247, 0.94), darkWall: mat(0x24262a, 0.96),
  ceiling: mat(0x17191d, 0.96), trim: mat(0x68645d, 0.76, 0.14), metal: mat(0x4a5054, 0.55, 0.6),
  mattress: mat(0x77766e, 0.95), sheet: mat(0x96958a, 0.98), dark: mat(0x111216, 0.93),
  rust: mat(0x55272b, 0.9), key: new THREE.MeshStandardMaterial({ color: 0xcba34d, roughness: 0.28, metalness: 0.74, emissive: 0x4a2905, emissiveIntensity: 0.5 }),
  paper: mat(0xcac3ae, 1), glass: new THREE.MeshStandardMaterial({color:0x263538,roughness:.2,metalness:.25,transparent:true,opacity:.42}),

};
function makeGrimeTexture(kind) {
  const canvas=document.createElement('canvas'); canvas.width=512; canvas.height=512;
  const ctx=canvas.getContext('2d');
  let seed=kind==='wall'?173:419;
  const rand=()=>{seed=(seed*1664525+1013904223)>>>0;return seed/4294967296;};
  if(kind==='wall'){
    ctx.fillStyle='#77766f';ctx.fillRect(0,0,512,512);
    for(let i=0;i<1800;i++){
      const x=rand()*512,y=rand()*512,r=1+rand()*13;
      ctx.fillStyle=rand()>.5?'rgba(25,29,28,.055)':'rgba(226,218,198,.045)';
      ctx.beginPath();ctx.ellipse(x,y,r,r*(.25+rand()*.8),0,0,Math.PI*2);ctx.fill();
    }
    for(let i=0;i<26;i++){
      const x=rand()*512,w=2+rand()*16,h=35+rand()*240;
      const g=ctx.createLinearGradient(x,0,x+w,h);
      g.addColorStop(0,'rgba(24,31,30,0)');g.addColorStop(.45,'rgba(25,32,31,.16)');g.addColorStop(1,'rgba(25,32,31,0)');
      ctx.fillStyle=g;ctx.fillRect(x,0,w,h);
    }
    for(let i=0;i<120;i++){ctx.fillStyle='rgba(35,31,27,.22)';ctx.fillRect(rand()*512,rand()*512,1+rand()*5,1+rand()*3);}
  }else{
    ctx.fillStyle='#55595a';ctx.fillRect(0,0,512,512);
    for(let x=0;x<=512;x+=128){ctx.fillStyle='rgba(13,16,17,.5)';ctx.fillRect(x,0,3,512);}
    for(let y=0;y<=512;y+=128){ctx.fillStyle='rgba(13,16,17,.5)';ctx.fillRect(0,y,512,3);}
    for(let i=0;i<900;i++){const x=rand()*512,y=rand()*512;ctx.fillStyle=rand()>.5?'rgba(220,215,194,.045)':'rgba(8,10,11,.11)';ctx.beginPath();ctx.arc(x,y,rand()*5,0,Math.PI*2);ctx.fill();}
    for(let i=0;i<24;i++){ctx.strokeStyle='rgba(15,17,17,.16)';ctx.lineWidth=1+rand()*2;ctx.beginPath();const x=rand()*512,y=rand()*512;ctx.moveTo(x,y);ctx.lineTo(x+(rand()-.5)*100,y+(rand()-.5)*50);ctx.stroke();}
  }
  const texture=new THREE.CanvasTexture(canvas);texture.colorSpace=THREE.SRGBColorSpace;
  texture.wrapS=texture.wrapT=THREE.RepeatWrapping;texture.repeat.set(kind==='wall'?2.5:2,kind==='wall'?1.5:2);
  texture.anisotropy=4;return texture;
}
const wallGrime=makeGrimeTexture('wall'), floorGrime=makeGrimeTexture('floor');
const wallData=wallGrime.clone(),floorData=floorGrime.clone();
wallData.colorSpace=THREE.NoColorSpace;floorData.colorSpace=THREE.NoColorSpace;
M.wall.map=wallGrime;M.wall.bumpMap=wallData;M.wall.bumpScale=.075;M.wall.roughnessMap=wallData;
M.darkWall.map=wallGrime;M.darkWall.bumpMap=wallData;M.darkWall.bumpScale=.045;
M.floor.map=floorGrime;M.floor.bumpMap=floorData;M.floor.bumpScale=.035;M.floor.roughnessMap=floorData;
M.ceiling.map=wallGrime;M.ceiling.bumpMap=wallData;M.ceiling.bumpScale=.018;
let scene, camera, renderer, composer, normalPass, ssaoEffect, toneMappingEffect, controls, world, kcc, playerBody, playerCollider, navGraph, navWorldPoints = new Map(), navGridLookup = new Map();
let flashlightVolume;
let flashlight, flashlightTarget, flashlightOn = true, battery = 100, exitDoor, exitPivot, exitCollider, exitOpen = false;
let enemyGroup, enemyModel, enemyLight, enemyMixer, enemyClips = {}, enemyFallback = false, enemyProcedural = false, enemyAssetName = 'procedural hunter';
let backroomLoaded = false, backroomGroup = null, backroomBounds = null, playerSpawn = null, enemySpawn = null, houseGroup = null, houseMixer = null, finaleActive = false, finaleClock = 0, receiverConsole = null;
let apparitionGroup, apparitionModel, apparitionActive = false, apparitionClock = 0, nextApparitionAt = 32;
let signalStations = [], hidingSpots = [], hospitalDoors = [], interactive = [], wallVisuals = [], lamps = [], nearestInteractable = null, wallParts = [], trimParts = [];
let isPlayerHidden = false, currentHideSpot = null, restoreFlashlightAfterHide = false;
let state = 'menu', elapsed = 0, messageTimer = 0, threat = 0, verticalSpeed = 0, bob = 0, footstep = 0, initializationError = null, frameCount = 0, gameReady = false;
let nextHospitalEvent = 38, hospitalEventCount = 0, hospitalEventCooldown = 0;
let lastDesired = { x: 0, y: 0, z: 0 }, lastActual = { x: 0, y: 0, z: 0 };
let enemyMode = 'LURK', enemyPath = [], enemyPathIndex = 0, patrolTarget = null, pathClock = 0, searchClock = 0;
let hunterNoiseTarget = new THREE.Vector3(), hunterNoiseClock = 0, hunterNoiseStrength = 0;
let lastKnown = new THREE.Vector3(), audioContext, masterGain, audioReady = false, heartbeatClock = 0;
const moveKeys = new Set(), clock = new THREE.Clock(), raycaster = new THREE.Raycaster(), clearanceRaycaster = new THREE.Raycaster(), navigationRaycaster = new THREE.Raycaster();
const clearanceDirections = [
  new THREE.Vector3(1,0,0), new THREE.Vector3(-1,0,0), new THREE.Vector3(0,0,1), new THREE.Vector3(0,0,-1),
];
const forward = new THREE.Vector3(), right = new THREE.Vector3(), move = new THREE.Vector3(), direction = new THREE.Vector3();

function cellPos(row, col) { return new THREE.Vector3((col - (COLS - 1) / 2) * CELL, 0, (row - (ROWS - 1) / 2) * CELL); }
function toCell(pos) {
  return { row: THREE.MathUtils.clamp(Math.round(pos.z / CELL + (ROWS - 1) / 2), 0, ROWS - 1), col: THREE.MathUtils.clamp(Math.round(pos.x / CELL + (COLS - 1) / 2), 0, COLS - 1) };
}
function openCell(r, c) { return walkable.has(r + ',' + c); }
function box(w, h, d, material, pos, parent = scene) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
  mesh.position.copy(pos); mesh.castShadow = true; mesh.receiveShadow = true; parent.add(mesh); return mesh;
}
function fixedBox(w, h, d, pos, rotationY = 0, tag = 'wall') {
  const q = { x: 0, y: Math.sin(rotationY / 2), z: 0, w: Math.cos(rotationY / 2) };
  const body = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(pos.x, pos.y, pos.z).setRotation(q));
  const collider = world.createCollider(RAPIER.ColliderDesc.cuboid(w / 2, h / 2, d / 2), body);
  return { body, collider, tag };
}
function cylinder(radius, height, material, pos, parent = scene, segments = 10) {
  const mesh = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, height, segments), material);
  mesh.position.copy(pos); mesh.castShadow = true; mesh.receiveShadow = true; parent.add(mesh); return mesh;
}
function addWall(w, d, pos) {
  // Batch static wall visuals to keep the level's draw-call count low.
  const wallGeometry = new THREE.BoxGeometry(w, WALL_H, d);
  wallGeometry.translate(pos.x, WALL_H / 2, pos.z);
  wallParts.push(wallGeometry);
  const trimGeometry = new THREE.BoxGeometry(w, 0.13, d + 0.035);
  trimGeometry.translate(pos.x, 0.11, pos.z);
  trimParts.push(trimGeometry);
  fixedBox(w, WALL_H, d, new THREE.Vector3(pos.x, WALL_H / 2, pos.z));
}
function addLamp(row, col, power) {
  const p = cellPos(row, col);
  box(1.12, 0.11, 0.4, M.dark, new THREE.Vector3(p.x, WALL_H - 0.23, p.z));
  const tube = box(0.88, 0.035, 0.18, new THREE.MeshStandardMaterial({ color: 0xa9c2ca, emissive: 0x94b6c0, emissiveIntensity: 0.8 }), new THREE.Vector3(p.x, WALL_H - 0.3, p.z));
  const light = new THREE.PointLight(0xc7e4f0, power * 2.8, 12, 1.65); light.position.set(p.x, WALL_H - 0.48, p.z); scene.add(light);
  lamps.push({ tube, light, base: power * 2.8, clock: Math.random() * 10 });
}
function drawHospital() {
  const floorParts = [], ceilingParts = [];
  for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
    if (!openCell(r, c)) continue;
    const p = cellPos(r, c);
    const fg = new THREE.BoxGeometry(CELL - 0.06, 0.22, CELL - 0.06); fg.translate(p.x, -0.12, p.z); floorParts.push(fg);
    if ((r + c) % 4 !== 0) { const cg = new THREE.BoxGeometry(CELL - 0.06, 0.18, CELL - 0.06); cg.translate(p.x, WALL_H + 0.08, p.z); ceilingParts.push(cg); }
    if (!openCell(r, c - 1)) addWall(WALL_T, CELL, new THREE.Vector3(p.x - CELL / 2, 0, p.z));
    if (!openCell(r, c + 1)) addWall(WALL_T, CELL, new THREE.Vector3(p.x + CELL / 2, 0, p.z));
    if (!openCell(r - 1, c)) addWall(CELL, WALL_T, new THREE.Vector3(p.x, 0, p.z - CELL / 2));
    if (!openCell(r + 1, c)) addWall(CELL, WALL_T, new THREE.Vector3(p.x, 0, p.z + CELL / 2));
  }
  const wallMesh = new THREE.Mesh(mergeGeometries(wallParts, false), M.wall);
  wallMesh.castShadow = true; wallMesh.receiveShadow = true; scene.add(wallMesh); wallVisuals.push(wallMesh);
  scene.add(new THREE.Mesh(mergeGeometries(trimParts, false), M.darkWall));
  const floorMesh = new THREE.Mesh(mergeGeometries(floorParts, false), M.floor); floorMesh.receiveShadow = true; scene.add(floorMesh);
  const ceilingMesh = new THREE.Mesh(mergeGeometries(ceilingParts, false), M.ceiling); ceilingMesh.receiveShadow = true; scene.add(ceilingMesh);
  for (const [r, c, power] of [[1,2,.72],[1,7,.45],[3,5,.6],[5,3,.65],[5,7,.4],[8,2,.35],[8,7,.52]]) addLamp(r, c, power);
  buildBeds(); buildCurtains(); buildNurseStation(); buildHospitalDetails(); buildHospitalAtmosphere(); buildHospitalDoors();
}
function buildBeds() {
  for (const b of [{ r:1,c:2,rot:0 }, { r:1,c:7,rot:Math.PI/2 }, { r:3,c:5,rot:Math.PI/2 }, { r:8,c:2,rot:0 }]) {
    const p = cellPos(b.r, b.c), g = new THREE.Group(); g.position.copy(p); g.rotation.y = b.rot; scene.add(g);
    fixedBox(2.42,.92,1.08,new THREE.Vector3(p.x,.53,p.z),b.rot,'patient-bed');
    box(2.38,.16,1.08,M.metal,new THREE.Vector3(0,.57,0),g);
    box(2.2,.25,1.0,M.mattress,new THREE.Vector3(0,.77,0),g);
    box(.5,.11,.84,M.sheet,new THREE.Vector3(-.55,.95,0),g);
    for (const x of [-1.02,1.02]) for (const z of [-.42,.42]) {
      cylinder(.04,.52,M.metal,new THREE.Vector3(x,.28,z),g,8);
      cylinder(.105,.055,M.dark,new THREE.Vector3(x,.03,z),g,8);
    }
    box(2.45,.08,.1,M.metal,new THREE.Vector3(-1.18,1.05,0),g);
    box(2.45,.08,.1,M.metal,new THREE.Vector3(1.18,1.05,0),g);
  }
}
function buildNurseStation() {
  const p = cellPos(5,3);
  const g = new THREE.Group(); g.position.copy(p); scene.add(g);
  const brass = mat(0x75664b,.48,.62), upholstery = mat(0x343b3b,.96), wood = mat(0x292a28,.82), paper = mat(0xc5bdab,.98);
  // Reception counter: layered kick plate, worn worktop, service lip and recessed front panels.
  fixedBox(3.25,1.08,1.1,new THREE.Vector3(p.x,.58,p.z-.65),0,'reception-desk');
  box(3.25,1.08,1.1,M.dark,new THREE.Vector3(0,.58,-.65),g);
  box(3.45,.12,1.2,M.trim,new THREE.Vector3(0,1.18,-.65),g);
  box(3.2,.07,1.12,wood,new THREE.Vector3(0,.49,-.65),g);
  box(3.16,.08,.045,brass,new THREE.Vector3(0,.22,-.085),g);
  for(const x of [-1.12,0,1.12]){
    box(.88,.53,.035,M.darkWall,new THREE.Vector3(x,.65,-.082),g);
    box(.78,.035,.025,M.metal,new THREE.Vector3(x,.43,-.055),g);
  }
  // Raised privacy screen with a frosted upper edge and metal stanchions.
  box(2.35,.5,.06,M.metal,new THREE.Vector3(0,1.55,-.95),g);
  const glassMat = new THREE.MeshPhysicalMaterial({color:0x9fb4b1,roughness:.16,metalness:.08,transparent:true,opacity:.22,transmission:.25});
  box(2.18,.4,.025,glassMat,new THREE.Vector3(0,1.57,-.91),g);
  for(const x of [-1.05,1.05]) cylinder(.035,.56,brass,new THREE.Vector3(x,1.55,-.91),g,10);
  // Working terminal, keyboard, mouse, desk phone and paperwork.
  const screen = new THREE.MeshStandardMaterial({color:0x081416,emissive:0x174448,emissiveIntensity:.7,roughness:.32});
  box(.82,.5,.06,M.dark,new THREE.Vector3(.62,1.61,-.49),g);
  box(.75,.42,.025,screen,new THREE.Vector3(.62,1.62,-.455),g);
  box(.09,.18,.09,M.metal,new THREE.Vector3(.62,1.31,-.49),g);
  box(.42,.025,.22,M.darkWall,new THREE.Vector3(.62,1.25,-.38),g);
  box(.58,.035,.2,M.metal,new THREE.Vector3(.45,1.25,-.3),g);
  box(.17,.025,.2,M.dark,new THREE.Vector3(.96,1.25,-.3),g);
  const phone=box(.34,.12,.25,M.darkWall,new THREE.Vector3(-.88,1.27,-.42),g);
  box(.2,.035,.08,M.metal,new THREE.Vector3(-.88,1.34,-.42),g);
  for(let n=0;n<9;n++)box(.035,.012,.025,M.paper,new THREE.Vector3(-1.0+(n%3)*.1,1.345,-.48+Math.floor(n/3)*.055),g);
  for(let n=0;n<3;n++){
    const file=box(.32,.045,.24,n===1?M.paper:paper,new THREE.Vector3(-.25,1.27+n*.045,-.32),g);
    file.rotation.y=(n-1)*.09;
    box(.12,.012,.018,mat(0x6e3935,.95),new THREE.Vector3(-.25,1.297+n*.045,-.2),g);
  }
  // A small articulated task lamp, deliberately the only warm pool of light at the desk.
  const lampBase=cylinder(.13,.035,brass,new THREE.Vector3(1.25,1.27,-.38),g,16);
  cylinder(.025,.34,M.metal,new THREE.Vector3(1.25,1.43,-.38),g,10);
  const shade= new THREE.Mesh(new THREE.ConeGeometry(.16,.18,16,1,true),brass);shade.position.set(1.25,1.59,-.38);shade.rotation.x=Math.PI;g.add(shade);
  const deskGlow=new THREE.PointLight(0xe3bd83,.28,2.2);deskGlow.position.set(1.25,1.52,-.38);g.add(deskGlow);
  // Front waiting area: two connected vinyl chairs and a low, scuffed coffee table.
  const waiting=new THREE.Group();waiting.position.set(p.x-1.1,0,p.z+1.55);scene.add(waiting);
  for(let n=0;n<2;n++){
    const x=n*.92;
    box(.78,.13,.72,M.metal,new THREE.Vector3(x,.48,0),waiting);
    box(.72,.16,.62,upholstery,new THREE.Vector3(x,.62,0),waiting);
    box(.72,.78,.14,upholstery,new THREE.Vector3(x,.96,-.27),waiting);
    for(const dx of [-.3,.3])cylinder(.035,.43,brass,new THREE.Vector3(x+dx,.22,.22),waiting,8);
  }
  const table=new THREE.Group();table.position.set(p.x+1.15,0,p.z+1.72);scene.add(table);
  box(.72,.08,.5,wood,new THREE.Vector3(0,.48,0),table);
  for(const x of [-.27,.27])for(const z of [-.17,.17])cylinder(.025,.46,M.metal,new THREE.Vector3(x,.23,z),table,8);
  box(.28,.018,.2,paper,new THREE.Vector3(-.08,.53,-.02),table);
  // Reception wall identity and patient wayfinding.
  const plaqueCanvas=document.createElement('canvas');plaqueCanvas.width=768;plaqueCanvas.height=256;
  const ctx=plaqueCanvas.getContext('2d');
  ctx.fillStyle='#202626';ctx.fillRect(0,0,768,256);
  ctx.strokeStyle='#a18d68';ctx.lineWidth=7;ctx.strokeRect(12,12,744,232);
  ctx.fillStyle='#d8d1bd';ctx.font='bold 56px Georgia';ctx.textAlign='center';ctx.fillText('ST. AGNES',384,112);
  ctx.font='26px monospace';ctx.fillStyle='#aab8b3';ctx.fillText('GENERAL HOSPITAL  •  EST. 1978',384,168);
  const plaqueTex=new THREE.CanvasTexture(plaqueCanvas);plaqueTex.colorSpace=THREE.SRGBColorSpace;
  const plaque=new THREE.Mesh(new THREE.PlaneGeometry(2.25,.75),new THREE.MeshStandardMaterial({map:plaqueTex,roughness:.78}));
  plaque.position.set(p.x,2.62,p.z-2.48);scene.add(plaque);
  const boardCanvas=document.createElement('canvas');boardCanvas.width=512;boardCanvas.height=512;
  const bctx=boardCanvas.getContext('2d');bctx.fillStyle='#d4cbb5';bctx.fillRect(0,0,512,512);
  bctx.fillStyle='#303c3b';bctx.fillRect(0,0,512,78);bctx.fillStyle='#e3dfd1';bctx.font='bold 34px monospace';bctx.fillText('PATIENT SERVICES',24,51);
  bctx.font='25px monospace';bctx.fillStyle='#38413e';
  ['01  WARD A  →','02  WARD B  →','03  SURGERY  →','04  RECORDS  →','B2  SERVICE  ↓'].forEach((t,n)=>bctx.fillText(t,28,145+n*65));
  const boardTex=new THREE.CanvasTexture(boardCanvas);boardTex.colorSpace=THREE.SRGBColorSpace;
  const board=new THREE.Mesh(new THREE.PlaneGeometry(.9,.9),new THREE.MeshStandardMaterial({map:boardTex,roughness:.95}));
  board.position.set(p.x+2.48,1.95,p.z-.5);board.rotation.y=-Math.PI/2;scene.add(board);
  // Wall clock and a framed, water-damaged evacuation plan.
  const clockFace=new THREE.Mesh(new THREE.CircleGeometry(.28,32),mat(0xc9c3b1,.9));clockFace.position.set(p.x-2.48,2.28,p.z-.55);clockFace.rotation.y=Math.PI/2;scene.add(clockFace);
  const clockRim=new THREE.Mesh(new THREE.TorusGeometry(.3,.035,8,32),brass);clockRim.position.copy(clockFace.position);clockRim.rotation.y=Math.PI/2;scene.add(clockRim);
  const hand=new THREE.Mesh(new THREE.BoxGeometry(.018,.2,.012),M.dark);hand.position.set(p.x-2.465,2.31,p.z-.58);hand.rotation.z=-.7;scene.add(hand);
  const minute=new THREE.Mesh(new THREE.BoxGeometry(.015,.13,.012),M.dark);minute.position.set(p.x-2.46,2.25,p.z-.5);minute.rotation.z=1.1;scene.add(minute);
  const posterCanvas=document.createElement('canvas');posterCanvas.width=384;posterCanvas.height=512;
  const pc=posterCanvas.getContext('2d');pc.fillStyle='#c8c0aa';pc.fillRect(0,0,384,512);pc.fillStyle='#4c5651';pc.fillRect(0,0,384,72);
  pc.fillStyle='#e5dfd0';pc.font='bold 24px monospace';pc.fillText('FIRE PLAN',24,45);
  pc.strokeStyle='#8d5147';pc.lineWidth=8;pc.strokeRect(50,120,284,300);
  for(let n=0;n<4;n++){pc.strokeStyle='#66736b';pc.lineWidth=5;pc.strokeRect(76+(n%2)*112,150+Math.floor(n/2)*110,82,78);}
  pc.strokeStyle='#9a4d42';pc.lineWidth=8;pc.beginPath();pc.moveTo(90,390);pc.lineTo(285,145);pc.stroke();
  const posterTex=new THREE.CanvasTexture(posterCanvas);posterTex.colorSpace=THREE.SRGBColorSpace;
  const poster=new THREE.Mesh(new THREE.PlaneGeometry(.58,.78),new THREE.MeshStandardMaterial({map:posterTex,roughness:1}));
  poster.position.set(p.x-2.48,1.45,p.z+.85);poster.rotation.y=Math.PI/2;scene.add(poster);
  // Large rubber entry mat with a faded hospital seal.
  const matCanvas=document.createElement('canvas');matCanvas.width=512;matCanvas.height=256;
  const mc=matCanvas.getContext('2d');mc.fillStyle='#171b1b';mc.fillRect(0,0,512,256);
  for(let x=12;x<512;x+=18)for(let y=12;y<256;y+=18){mc.fillStyle='#303535';mc.fillRect(x,y,8,8);}
  mc.strokeStyle='#777363';mc.lineWidth=5;mc.strokeRect(10,10,492,236);
  mc.fillStyle='#8b8878';mc.font='bold 38px Georgia';mc.textAlign='center';mc.fillText('ST. AGNES',256,145);
  const matTex=new THREE.CanvasTexture(matCanvas);matTex.colorSpace=THREE.SRGBColorSpace;
  const entryMat=new THREE.Mesh(new THREE.PlaneGeometry(2.5,1.05),new THREE.MeshStandardMaterial({map:matTex,roughness:1}));
  entryMat.rotation.x=-Math.PI/2;entryMat.position.set(p.x+1.05,.006,p.z+2.15);scene.add(entryMat);
  // Dying indoor plant in a cracked ceramic planter softens the empty corner.
  const planter=new THREE.Group();planter.position.set(p.x-2.05,0,p.z+1.9);scene.add(planter);
  const pot= new THREE.Mesh(new THREE.CylinderGeometry(.28,.21,.48,18),mat(0x55534b,.95));pot.position.y=.24;planter.add(pot);
  cylinder(.2,.025,mat(0x292b28,.98),new THREE.Vector3(0,.49,0),planter,16);
  const stemMat=mat(0x39483c,.98);
  for(let n=0;n<7;n++){
    const a=n*2.399, len=.55+(n%3)*.12;
    const leaf=new THREE.Mesh(new THREE.SphereGeometry(.11,8,6),stemMat);
    leaf.scale.set(.55,1.8,.42);leaf.position.set(Math.cos(a)*len*.42,.75+(n%3)*.19,Math.sin(a)*len*.42);leaf.rotation.z=Math.cos(a)*.7;planter.add(leaf);
  }
  // The old reception bell is a small, usable-looking focal prop.
  cylinder(.065,.025,brass,new THREE.Vector3(p.x-.12,1.27,p.z-.24),scene,16);
  const bellTop=new THREE.Mesh(new THREE.SphereGeometry(.045,10,8),brass);bellTop.position.set(p.x-.12,1.31,p.z-.24);scene.add(bellTop);
  const note=box(.42,.018,.3,M.paper,new THREE.Vector3(p.x-.7,1.27,p.z-.48));
  note.userData.targetType='note';interactive.push(note);
}
function hospitalSign(text, position, rotationY = 0, width = 1.65) {
  const canvas = document.createElement('canvas'); canvas.width = 512; canvas.height = 128;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#171b1c'; ctx.fillRect(0,0,512,128);
  ctx.strokeStyle = '#7c8580'; ctx.lineWidth = 5; ctx.strokeRect(5,5,502,118);
  ctx.fillStyle = '#c4c4b7'; ctx.font = '600 38px monospace'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(text.toUpperCase(),256,64,470);
  const texture = new THREE.CanvasTexture(canvas); texture.colorSpace = THREE.SRGBColorSpace;
  const panel = new THREE.Mesh(new THREE.PlaneGeometry(width,.42),new THREE.MeshStandardMaterial({map:texture,roughness:.88,metalness:.12}));
  panel.position.copy(position); panel.rotation.y=rotationY; scene.add(panel); return panel;
}
function setHospitalDoorState(door, open) {
  if(!door || door.open===open)return;
  if(open){
    if(door.collider){world.removeCollider(door.collider,true);door.collider=null;}
    if(door.body){world.removeRigidBody(door.body);door.body=null;}
    door.pivot.rotation.y=door.openAngle;
    door.open=true;
  }else{
    door.pivot.rotation.y=0;
    const center=door.position.clone().add(new THREE.Vector3(0,1.25,0).applyAxisAngle(new THREE.Vector3(0,1,0),door.rotationY));
    const fixed=fixedBox(2.35,2.5,.14,center,door.rotationY,'fire-door');
    door.body=fixed.body;door.collider=fixed.collider;door.open=false;
  }
}
function buildHospitalDoors() {
  hospitalDoors=[];
  const entries=[
    {name:'WARD A FIRE DOOR',a:[1,1],b:[2,1]},
    {name:'WARD B FIRE DOOR',a:[1,8],b:[2,8]},
    {name:'SURGERY FIRE DOOR',a:[4,5],b:[5,5]},
    {name:'ECHO LAB FIRE DOOR',a:[7,7],b:[8,7]},
  ];
  for(const entry of entries){
    const a=cellPos(entry.a[0],entry.a[1]),b=cellPos(entry.b[0],entry.b[1]);
    const position=new THREE.Vector3((a.x+b.x)/2,0,(a.z+b.z)/2);
    const frame=new THREE.Group();frame.position.copy(position);scene.add(frame);
    const frameMat=M.metal,doorMat=new THREE.MeshStandardMaterial({color:0x343a3b,roughness:.76,metalness:.28});
    for(const side of [-1,1]){
      box(.16,2.72,.2,frameMat,new THREE.Vector3(side*1.28,1.36,0),frame);
      const panel=box(1.28,2.55,.2,M.darkWall,new THREE.Vector3(side*1.91,1.275,0),frame);wallVisuals.push(panel);
      fixedBox(1.28,2.55,.2,new THREE.Vector3(position.x+side*1.91,1.275,position.z),0,'fire-door-sidewall');
    }
    box(2.72,.18,.2,frameMat,new THREE.Vector3(0,2.66,0),frame);
    const pivot=new THREE.Group();pivot.position.set(-1.19,0,0);frame.add(pivot);
    const leaf=box(2.35,2.5,.13,doorMat,new THREE.Vector3(1.175,1.25,0),pivot);wallVisuals.push(leaf);
    box(.62,.58,.035,M.glass,new THREE.Vector3(1.18,1.76,.085),pivot);
    box(.48,.035,.045,M.metal,new THREE.Vector3(1.18,1.25,.09),pivot);
    cylinder(.045,.09,M.trim,new THREE.Vector3(2.08,1.22,.1),pivot,8);
    const door={name:entry.name,position,pivot,open:true,openAngle:-Math.PI/2,rotationY:0,body:null,collider:null};
    pivot.rotation.y=door.openAngle;
    const root=frame;root.userData={targetType:'door',doorIndex:hospitalDoors.length,name:entry.name};
    interactive.push(root);hospitalDoors.push(door);
  }
}
function buildHospitalDetails() {
  hospitalSign('ST AGNES / MAIN RECEPTION',new THREE.Vector3(cellPos(5,1).x-CELL/2+.05,2.72,cellPos(5,1).z),Math.PI/2,2.35);
  hospitalSign('WARD A / PATIENT ROOMS',new THREE.Vector3(cellPos(1,4).x,2.65,cellPos(1,4).z-2.62),0,1.85);
  hospitalSign('WARD B / OBSERVATION',new THREE.Vector3(cellPos(5,8).x,2.65,cellPos(5,8).z-2.62),0,1.85);
  hospitalSign('SURGERY // RESTRICTED',new THREE.Vector3(cellPos(3,7).x+CELL/2-.05,2.65,cellPos(3,7).z),-Math.PI/2,2.0);
  hospitalSign('ECHO RESEARCH / AUTHORIZED STAFF',new THREE.Vector3(cellPos(8,9).x+CELL/2-.05,2.65,cellPos(8,9).z),-Math.PI/2,2.3);
  hospitalSign('B2 / SERVICE ACCESS',new THREE.Vector3(cellPos(7,2).x,2.65,cellPos(7,2).z-2.62),0,1.8);
  for (const [r,c,rot] of [[1,4,0],[5,1,Math.PI/2],[5,8,Math.PI/2],[8,5,0]]) {
    const p=cellPos(r,c), rail=new THREE.Group(); rail.position.copy(p); rail.rotation.y=rot; scene.add(rail);
    box(3.4,.075,.075,M.metal,new THREE.Vector3(0,.92,-2.42),rail);
    for(const x of [-1.35,0,1.35]) box(.07,.34,.08,M.trim,new THREE.Vector3(x,.72,-2.42),rail);
  }
  const op=cellPos(3,5), trolley=new THREE.Group(); trolley.position.set(op.x+1.35,0,op.z+.45); scene.add(trolley);
  fixedBox(1.05,.86,.62,new THREE.Vector3(op.x+1.35,.43,op.z+.45),0,'surgery-trolley');
  box(1.05,.08,.62,M.metal,new THREE.Vector3(0,.78,0),trolley);
  box(.98,.07,.55,M.darkWall,new THREE.Vector3(0,.32,0),trolley);
  for(const x of [-.42,.42]) for(const z of [-.22,.22]) cylinder(.045,.62,M.metal,new THREE.Vector3(x,.34,z),trolley,8);
  for(let i=0;i<3;i++) box(.18,.025,.12,M.paper,new THREE.Vector3(-.25+i*.25,.84,0),trolley);
  const surgicalLamp=new THREE.Group(); surgicalLamp.position.set(op.x,3.05,op.z); scene.add(surgicalLamp);
  cylinder(.38,.09,M.metal,new THREE.Vector3(0,0,0),surgicalLamp,16);
  for(let i=0;i<4;i++){const a=i*Math.PI/2;const bulb=new THREE.Mesh(new THREE.CircleGeometry(.09,12),new THREE.MeshBasicMaterial({color:0xb7c5c2}));bulb.position.set(Math.cos(a)*.2,-.055,Math.sin(a)*.2);bulb.rotation.x=-Math.PI/2;surgicalLamp.add(bulb);}
  const lab=cellPos(8,7), bench=new THREE.Group(); bench.position.copy(lab); scene.add(bench);
  fixedBox(2.1,1.02,.78,new THREE.Vector3(lab.x,.51,lab.z),0,'echo-research-bench');
  box(2.1,.14,.78,M.darkWall,new THREE.Vector3(0,.88,0),bench);
  box(1.98,.08,.72,M.metal,new THREE.Vector3(0,.98,0),bench);
  for(const x of [-.82,.82]) box(.09,.86,.1,M.metal,new THREE.Vector3(x,.43,0),bench);
  box(.62,.5,.44,M.dark,new THREE.Vector3(-.42,1.27,-.08),bench);
  box(.48,.34,.035,new THREE.MeshStandardMaterial({color:0x102020,emissive:0x174c48,emissiveIntensity:.55}),new THREE.Vector3(-.42,1.29,.15),bench);
  for(let i=0;i<4;i++) box(.26,.018,.34,M.paper,new THREE.Vector3(.28+(i%2)*.32,1.04,-.12+Math.floor(i/2)*.2),bench);
  const red=new THREE.PointLight(0x9d2028,.22,3);red.position.set(.75,1.25,.25);bench.add(red);
  // B2 utility run: corroded service pipes and a failing junction box.
  const service=cellPos(7,2), pipeRack=new THREE.Group();pipeRack.position.copy(service);scene.add(pipeRack);
  for(const [y,z,radius] of [[2.65,-1.8,.075],[2.42,-1.55,.055],[2.82,-1.3,.045]]){
    const pipe=cylinder(radius,4.2,M.rust,new THREE.Vector3(0,y,z),pipeRack,12);pipe.rotation.z=Math.PI/2;
  }
  const junction=box(.62,.78,.24,M.darkWall,new THREE.Vector3(-1.85,1.62,-1.75),pipeRack);
  box(.42,.12,.04,mat(0x7c252a,.65,.18),new THREE.Vector3(-1.85,1.82,-1.61),pipeRack);
  const serviceLight=new THREE.PointLight(0x8e2828,.18,3);serviceLight.position.set(-1.85,2.15,-1.4);pipeRack.add(serviceLight);
  // Bedside cabinets and monitor stands make the two patient wings read differently.
  for(const [r,c,side] of [[1,2,1],[1,7,-1],[3,5,-1],[8,2,1]]){
    const p=cellPos(r,c),cabinet=new THREE.Group();cabinet.position.set(p.x+side*1.48,0,p.z+.25);scene.add(cabinet);
    fixedBox(.56,.72,.52,new THREE.Vector3(p.x+side*1.48,.36,p.z+.25),0,'bedside-cabinet');
    box(.56,.68,.52,M.darkWall,new THREE.Vector3(0,.34,0),cabinet);
    box(.6,.055,.56,M.trim,new THREE.Vector3(0,.7,0),cabinet);
    box(.36,.24,.025,M.metal,new THREE.Vector3(0,.43,.27),cabinet);
    const knob=cylinder(.035,.045,M.trim,new THREE.Vector3(.12,.43,.3),cabinet,8);knob.rotation.x=Math.PI/2;
  }
  for(const [r,c] of [[2,5],[4,5],[6,5],[8,5]]) {
    const p=cellPos(r,c); box(.12,.1,2.4,M.metal,new THREE.Vector3(p.x+2.42,3.2,p.z),scene);
  }
}

// Layered environmental dressing: architectural trim, medical infrastructure and floor storytelling.
function buildHospitalAtmosphere() {
  const stainless = new THREE.MeshStandardMaterial({ color:0x657176, roughness:.34, metalness:.72 });
  const enamel = new THREE.MeshStandardMaterial({ color:0xb9b7a9, roughness:.78, metalness:.08 });
  const rubber = new THREE.MeshStandardMaterial({ color:0x171a1b, roughness:.92 });
  const warning = new THREE.MeshStandardMaterial({ color:0x5a2925, roughness:.86 });
  const glowBlue = new THREE.MeshStandardMaterial({ color:0x9ab8bd, emissive:0x5c8c98, emissiveIntensity:.48, roughness:.4 });
  // Ceiling service conduits and recessed fluorescent fixtures give corridors a readable scale.
  for (const [r,c] of [[1,4],[3,4],[5,2],[5,6],[8,5],[9,5]]) {
    const p=cellPos(r,c), fixture=new THREE.Group(); fixture.position.set(p.x,WALL_H-.16,p.z); scene.add(fixture);
    box(1.72,.12,.62,M.dark,new THREE.Vector3(0,0,0),fixture);
    box(1.48,.035,.42,glowBlue,new THREE.Vector3(0,-.075,0),fixture);
    const light=new THREE.PointLight(0xa9c5cb,.22,6,2); light.position.set(0,-.22,0); fixture.add(light);
    for(const x of [-.72,.72]) box(.08,.035,.5,stainless,new THREE.Vector3(x,-.09,0),fixture);
  }
  // Medical gas outlets, call buttons and power rails along patient-room walls.
  for(const [r,c,side] of [[1,2,1],[1,7,-1],[3,5,1],[8,2,1]]) {
    const p=cellPos(r,c), panel=new THREE.Group(); panel.position.set(p.x+side*1.18,1.55,p.z-1.12); panel.rotation.y=side>0?Math.PI/2:-Math.PI/2; scene.add(panel);
    box(.72,.48,.07,enamel,new THREE.Vector3(0,0,0),panel);
    for(let i=0;i<3;i++){
      const port=cylinder(.065,.035,i===1?warning:stainless,new THREE.Vector3(-.22+i*.22,.07,.055),panel,12); port.rotation.x=Math.PI/2;
      box(.09,.035,.025,glowBlue,new THREE.Vector3(-.22+i*.22,-.12,.055),panel);
    }
    box(.16,.08,.035,warning,new THREE.Vector3(.22,-.19,.06),panel);
  }
  // Wall-mounted patient monitors with restrained green waveforms.
  for(const [r,c,side] of [[1,2,-1],[1,7,1],[3,5,-1],[8,2,-1]]) {
    const p=cellPos(r,c), monitor=new THREE.Group(); monitor.position.set(p.x+side*1.18,1.78,p.z+.35); monitor.rotation.y=side>0?-Math.PI/2:Math.PI/2; scene.add(monitor);
    box(.68,.48,.12,rubber,new THREE.Vector3(0,0,0),monitor);
    const screen=new THREE.Mesh(new THREE.PlaneGeometry(.57,.34),new THREE.MeshBasicMaterial({color:0x102b2a})); screen.position.z=.066; monitor.add(screen);
    const points=[]; for(let i=0;i<32;i++){const x=-.26+i*.016;const y=(i%9===4||i%9===5)?.09:Math.sin(i*.8)*.018;points.push(new THREE.Vector3(x,y,.073));}
    const line=new THREE.Line(new THREE.BufferGeometry().setFromPoints(points),new THREE.LineBasicMaterial({color:0x71b9a2})); monitor.add(line);
    const status=new THREE.PointLight(0x3d9c80,.08,1.4);status.position.set(0,-.2,.18);monitor.add(status);
  }
  // Floor scuffs and dried contamination are transparent, irregular decals rather than flat coloured tiles.
  let seed=781; const rand=()=>{seed=(seed*1664525+1013904223)>>>0;return seed/4294967296;};
  const decalCanvas=document.createElement('canvas');decalCanvas.width=256;decalCanvas.height=256;
  const ctx=decalCanvas.getContext('2d');ctx.clearRect(0,0,256,256);
  for(let i=0;i<90;i++){const x=128+(rand()-.5)*150,y=128+(rand()-.5)*150,rx=2+rand()*15,ry=2+rand()*9;ctx.fillStyle='rgba(26,20,18,'+(.025+rand()*.09)+')';ctx.beginPath();ctx.ellipse(x,y,rx,ry,rand()*Math.PI,0,Math.PI*2);ctx.fill();}
  const decalTexture=new THREE.CanvasTexture(decalCanvas);decalTexture.colorSpace=THREE.SRGBColorSpace;
  const decalMaterial=new THREE.MeshBasicMaterial({map:decalTexture,transparent:true,depthWrite:false,polygonOffset:true,polygonOffsetFactor:-2});
  for(const [r,c] of [[1,3],[2,4],[3,5],[5,2],[5,7],[7,2],[8,6],[9,4]]){
    const p=cellPos(r,c),decal=new THREE.Mesh(new THREE.PlaneGeometry(2.2,2.0),decalMaterial);decal.rotation.x=-Math.PI/2;decal.position.set(p.x,.002,p.z);decal.rotation.z=rand()*Math.PI;scene.add(decal);
  }
  // Rusted service pipework, cable trays and junction boxes in the B2 wing.
  const service=cellPos(7,2),rack=new THREE.Group();rack.position.copy(service);scene.add(rack);
  for(const [y,z,rad] of [[3.12,-2.18,.055],[2.94,-1.98,.085],[2.76,-1.78,.045]]){
    const pipe=cylinder(rad,4.65,stainless,new THREE.Vector3(0,y,z),rack,14);pipe.rotation.z=Math.PI/2;
    for(const x of [-1.8,-.6,.6,1.8]){const clamp=cylinder(rad*1.5,.08,M.dark,new THREE.Vector3(x,y,z),rack,12);clamp.rotation.z=Math.PI/2;}
  }
  box(1.0,.12,.24,M.dark,new THREE.Vector3(0,3.31,-2.22),rack);
  for(let i=0;i<8;i++)box(.025,.025,.25,warning,new THREE.Vector3(-.42+i*.12,3.39,-2.22),rack);
  const junction=box(.52,.68,.2,M.darkWall,new THREE.Vector3(-2.05,1.72,-1.82),rack);
  box(.32,.18,.025,warning,new THREE.Vector3(-2.05,1.84,-1.70),rack);
  const alarm=new THREE.PointLight(0xa52c28,.16,2.4);alarm.position.set(-2.05,2.1,-1.55);rack.add(alarm);
  // Operating theatre gets a proper multi-bulb surgical head and articulated arm.
  const op=cellPos(3,5),arm=new THREE.Group();arm.position.set(op.x-.65,3.18,op.z-.25);scene.add(arm);
  cylinder(.055,.52,stainless,new THREE.Vector3(0,.05,0),arm,12);
  const head=new THREE.Group();head.position.set(0,-.22,0);arm.add(head);
  cylinder(.48,.12,stainless,new THREE.Vector3(0,0,0),head,24);
  for(let i=0;i<8;i++){const a=i*Math.PI/4;const bulb=new THREE.Mesh(new THREE.CircleGeometry(.075,12),new THREE.MeshBasicMaterial({color:0xd8e7df}));bulb.position.set(Math.cos(a)*.3,-.065,Math.sin(a)*.3);bulb.rotation.x=-Math.PI/2;head.add(bulb);}
  const surgicalBeam=new THREE.SpotLight(0xd6e4dc,1.15,5,Math.PI/5,.7,1.5);surgicalBeam.position.set(op.x-.65,2.9,op.z-.25);surgicalBeam.target.position.set(op.x+1.35,.9,op.z+.45);scene.add(surgicalBeam,surgicalBeam.target);
  // ECHO lab: glass specimen cylinders and a cold instrument status strip.
  const lab=cellPos(8,7),specimens=new THREE.Group();specimens.position.set(lab.x+.72,0,lab.z-.18);scene.add(specimens);
  const glass=new THREE.MeshPhysicalMaterial({color:0x8bb9b6,roughness:.12,metalness:.08,transparent:true,opacity:.3,transmission:.25});
  for(let i=0;i<3;i++){
    const x=-.48+i*.48;
    cylinder(.13,.46,glass,new THREE.Vector3(x,1.22,0),specimens,18);
    cylinder(.135,.035,stainless,new THREE.Vector3(x,1.0,0),specimens,18);
    cylinder(.135,.035,stainless,new THREE.Vector3(x,1.45,0),specimens,18);
    const fluid=cylinder(.095,.16,mat(0x6c292d,.28,.12),new THREE.Vector3(x,1.17,0),specimens,16);
  }
  const labStrip=new THREE.PointLight(0x4e9c91,.3,3);labStrip.position.set(lab.x,1.6,lab.z+.4);scene.add(labStrip);
}

function buildCurtains() {
  const fabric = new THREE.MeshStandardMaterial({ color:0x55575b, roughness:1, side:THREE.DoubleSide, transparent:true, opacity:.8 });
  for (const [r,c,axis] of [[3,2,'z'],[4,2,'z'],[7,2,'x'],[7,7,'x']]) {
    const p = cellPos(r,c), bar = new THREE.Group(); bar.position.copy(p); scene.add(bar);
    const length = axis === 'x' ? 2.1 : 2.65;
    box(length,.045,.045,M.metal,new THREE.Vector3(0,2.25,0),bar);
    const curtain = new THREE.Mesh(new THREE.PlaneGeometry(length,2.05,7,1),fabric); curtain.position.set(0,1.18,0); curtain.rotation.y = axis === 'x' ? Math.PI/2 : 0; bar.add(curtain);
    for (let i=0;i<7;i++) cylinder(.027,.027,M.metal,new THREE.Vector3(-length/2+i*length/6,2.2,0),bar,6);
  }
}
function buildExit() {
  const doorW = 2.35, z = EXIT_Z + .08, sideLen = (CELL - doorW)/2;
  addWall(sideLen,WALL_T,new THREE.Vector3(-doorW/2-sideLen/2,0,EXIT_Z));
  addWall(sideLen,WALL_T,new THREE.Vector3(doorW/2+sideLen/2,0,EXIT_Z));
  box(.16,WALL_H,.34,M.trim,new THREE.Vector3(-doorW/2,WALL_H/2,z));
  box(.16,WALL_H,.34,M.trim,new THREE.Vector3(doorW/2,WALL_H/2,z));
  box(doorW+.16,.17,.34,M.trim,new THREE.Vector3(0,WALL_H-.08,z));
  exitPivot = new THREE.Group(); exitPivot.position.set(-doorW/2,0,z+.11); scene.add(exitPivot);
  exitDoor = box(doorW,2.9,.13,mat(0x262b2f,.55,.52),new THREE.Vector3(doorW/2,1.45,0),exitPivot);
  box(.23,.23,.12,M.key,new THREE.Vector3(doorW-.28,1.42,.1),exitPivot);
  exitDoor.userData.targetType = 'exit'; interactive.push(exitDoor);
  createExitCollider();
  const sign = new THREE.MeshStandardMaterial({ color:0x18231c, emissive:0x1c422c, emissiveIntensity:.65 });
  box(1.02,.26,.05,sign,new THREE.Vector3(0,3.04,z-.12));
}
function createExitCollider() {
  if (exitCollider) return;
  const body = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0,1.48,EXIT_Z+.08));
  exitCollider = world.createCollider(RAPIER.ColliderDesc.cuboid(1.18,1.46,.14),body);
}
function removeExitCollider() { if (exitCollider) { world.removeCollider(exitCollider,true); exitCollider = null; } }
function buildSignalStations() {
  const spots = [
    { row:2, col:1, name:'WEST ECHO RELAY', phase:'PHASE 01 // LOCAL MEMORY' },
    { row:2, col:8, name:'NORTH ECHO RELAY', phase:'PHASE 02 // LIVE VOICE' },
    { row:8, col:2, name:'LOWER ECHO RELAY', phase:'PHASE 03 // SUBJECT 09' },
  ];
  signalStations = spots.map((s,i) => {
    const p = nearestNavigationPoint(cellPos(s.row,s.col), [...hidingSpots.map(spot=>spot.position), ...signalStations.map(station=>station.position)], 5.5), group = new THREE.Group();
    group.position.set(p.x,0,p.z);
    box(.56,.72,.56,M.darkWall,new THREE.Vector3(0,.36,0),group);
    box(.76,.12,.7,M.metal,new THREE.Vector3(0,.77,0),group);
    box(.55,.35,.08,M.dark,new THREE.Vector3(0,1.01,-.18),group);
    const status = new THREE.MeshStandardMaterial({color:0x4a151b,emissive:0x9c111d,emissiveIntensity:.12,roughness:.35,metalness:.3});
    const panel = box(.38,.16,.035,status,new THREE.Vector3(0,1.03,-.13),group);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(.16,.025,7,18),M.metal);
    ring.position.set(0,1.38,0); ring.rotation.x=Math.PI/2; group.add(ring);
    const orbMaterial = new THREE.MeshStandardMaterial({color:0x8c2026,emissive:0xa10c18,emissiveIntensity:.5,roughness:.24});
    const orb = new THREE.Mesh(new THREE.IcosahedronGeometry(.105,1),orbMaterial);
    orb.position.set(0,1.38,0); group.add(orb);
    const glow = new THREE.PointLight(0x9c141e,.24,3,2); glow.position.set(0,1.45,0); group.add(glow);
    for (const side of [-1,1]) {
      cylinder(.025,.26,M.trim,new THREE.Vector3(side*.28,1.02,-.18),group,7);
    }
    group.userData = {targetType:'station',stationIndex:i,name:s.name,phase:s.phase,activated:false,panel,orb,glow,ring,phaseOffset:i*1.8};
    scene.add(group); interactive.push(group); return group;
  });
  return signalStations;
}
function buildReceiverConsole() {
  const p = nearestNavigationPoint(cellPos(5,5), [...hidingSpots.map(spot=>spot.position), ...signalStations.map(station=>station.position)], 5.5), group = new THREE.Group();
  group.position.set(p.x,0,p.z);
  box(1.15,.82,.8,M.darkWall,new THREE.Vector3(0,.41,0),group);
  box(1.25,.12,.88,M.metal,new THREE.Vector3(0,.87,0),group);
  box(.78,.46,.06,M.dark,new THREE.Vector3(0,1.17,-.31),group);
  const screenMaterial = new THREE.MeshStandardMaterial({color:0x112322,emissive:0x1c6c5b,emissiveIntensity:.36,roughness:.35});
  box(.6,.29,.035,screenMaterial,new THREE.Vector3(0,1.18,-.265),group);
  const dial = new THREE.Mesh(new THREE.TorusGeometry(.105,.034,8,18),M.trim);
  dial.position.set(-.3,1.02,.15); dial.rotation.x=Math.PI/2; group.add(dial);
  const buttonMaterial = new THREE.MeshStandardMaterial({color:0x631b22,emissive:0x9d0b1b,emissiveIntensity:.22});
  const button = new THREE.Mesh(new THREE.CylinderGeometry(.09,.11,.07,12),buttonMaterial);
  button.position.set(.29,1.02,.15);group.add(button);
  const glow = new THREE.PointLight(0x237c66,.28,3,2);glow.position.set(0,1.35,0);group.add(glow);
  group.userData={targetType:'receiver',name:'ECHO INVERSION RECEIVER',screenMaterial,buttonMaterial,glow};
  scene.add(group);interactive.push(group);
  receiverConsole=group;
  return group;
}
async function loadBackroomEnvironment() {
  const url='/assets/psx_-_backroom.glb';
  try {
    const response=await fetch(url,{method:'HEAD'});
    if(!response.ok)return false;
    const gltf=await new GLTFLoader().loadAsync(url);
    backroomGroup=new THREE.Group();
    backroomGroup.name='ECHO Backroom Environment';
    backroomGroup.add(gltf.scene);
    backroomGroup.updateMatrixWorld(true);
    const originalBounds=new THREE.Box3().setFromObject(backroomGroup);
    const originalSize=originalBounds.getSize(new THREE.Vector3());
    if(originalSize.x<1||originalSize.z<1)throw new Error('Backroom GLB has invalid dimensions');
    // Fit the imported maze to the current play-space without changing its vertical proportions.
    backroomGroup.scale.set((COLS*CELL-4)/originalSize.x,1,(ROWS*CELL-2)/originalSize.z);
    backroomGroup.updateMatrixWorld(true);
    const scaledBounds=new THREE.Box3().setFromObject(backroomGroup);
    backroomGroup.position.x-= (scaledBounds.min.x+scaledBounds.max.x)/2;
    backroomGroup.position.z-= (scaledBounds.min.z+scaledBounds.max.z)/2;
    // The authored floor is at local y=-0.34. The overall bounds include stray geometry down at -1.246;
    // aligning that lowest vertex with y=0 lifts the actual floor into the player's capsule and blocks movement.
    backroomGroup.position.y = 0.34;
    backroomGroup.updateMatrixWorld(true);
    backroomGroup.traverse(node=>{
      if(!node.isMesh)return;
      node.castShadow=false;node.receiveShadow=false;
      node.frustumCulled=true;
      // Double-sided walls also make ray-based line-of-sight work from the inside of the maze.
      const makeDoubleSided=m=>{const c=m.clone();c.side=THREE.DoubleSide;return c;};
      node.material=Array.isArray(node.material)?node.material.map(makeDoubleSided):makeDoubleSided(node.material);
      wallVisuals.push(node);
      const geometry=node.geometry,position=geometry.attributes.position;
      if(!position||position.count<3)return;
      const vertices=new Float32Array(position.count*3),v=new THREE.Vector3();
      for(let i=0;i<position.count;i++){
        v.fromBufferAttribute(position,i).applyMatrix4(node.matrixWorld);
        vertices[i*3]=v.x;vertices[i*3+1]=v.y;vertices[i*3+2]=v.z;
      }
      const rawIndices=geometry.index?geometry.index.array:Array.from({length:position.count},(_,i)=>i);
      const indices=Uint32Array.from(rawIndices);
      try {
        const body=world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
        world.createCollider(RAPIER.ColliderDesc.trimesh(vertices,indices),body);
      } catch(error) {
        console.warn('Skipped one invalid backroom collision mesh.',error);
      }
    });
    scene.add(backroomGroup);
    backroomBounds = new THREE.Box3().setFromObject(backroomGroup);
    backroomLoaded=true;
    return true;
  } catch(error) {
    console.warn('Backroom GLB unavailable; using procedural fallback level.',error);
    backroomGroup=null;backroomLoaded=false;return false;
  }
}
function isHospitalPointClear(position, clearance = 0.56) {
  if (!wallVisuals.length) return true;
  const origin = new THREE.Vector3(position.x, .95, position.z);
  clearanceRaycaster.near = 0;
  clearanceRaycaster.far = clearance;
  for (const dir of clearanceDirections) {
    clearanceRaycaster.set(origin, dir);
    const hits = clearanceRaycaster.intersectObjects(wallVisuals, false);
    if (hits.length && hits[0].distance < clearance) return false;
  }
  return true;
}
function isBackroomPointClear(position, clearance = 0.56) {
  if (!backroomLoaded || !backroomBounds || wallVisuals.length === 0) return true;
  const margin = 0.9;
  if (position.x < backroomBounds.min.x + margin || position.x > backroomBounds.max.x - margin ||
      position.z < backroomBounds.min.z + margin || position.z > backroomBounds.max.z - margin) return false;
  // The ray height is above the floor and below the ceiling, so this checks walls and furniture,
  // not the floor plane that the character is supposed to stand on.
  const origin = new THREE.Vector3(position.x, 0.95, position.z);
  clearanceRaycaster.near = 0;
  clearanceRaycaster.far = clearance;
  for (const dir of clearanceDirections) {
    clearanceRaycaster.set(origin, dir);
    const hits = clearanceRaycaster.intersectObjects(wallVisuals, false);
    if (hits.length && hits[0].distance < clearance) return false;
  }
  return true;
}
function findSafeEnvironmentPosition(preferred, maxRadius = CELL, clearance = 0.56) {
  const base = preferred.clone();
  base.y = 0;
  if (!backroomLoaded || isBackroomPointClear(base, clearance)) return base;
  // Imported Backrooms geometry is not laid out like the procedural test grid. Find the nearest
  // actual open spot before placing the player, relays, receiver, or hunter.
  const step = 1.0;
  const rings = Math.ceil(maxRadius / step);
  const candidates = [];
  for (let ix = -rings; ix <= rings; ix++) {
    for (let iz = -rings; iz <= rings; iz++) {
      const dx = ix * step, dz = iz * step, distanceSq = dx * dx + dz * dz;
      if (distanceSq <= maxRadius * maxRadius) candidates.push({ dx, dz, distanceSq });
    }
  }
  candidates.sort((a, b) => a.distanceSq - b.distanceSq);
  for (const candidate of candidates) {
    const point = new THREE.Vector3(base.x + candidate.dx, 0, base.z + candidate.dz);
    if (isBackroomPointClear(point, clearance)) return point;
  }
  console.warn('No clear Backrooms position found near', base.toArray(), '- using its authored fallback position.');
  return base;
}
function buildHidingSpots() {
  const preferences = [cellPos(3,1), cellPos(6,9), cellPos(7,8)];
  const used = [];
  const rotations = [0, Math.PI / 2, Math.PI, -Math.PI / 2];
  hidingSpots = [];
  for (let i = 0; i < preferences.length; i++) {
    const position = nearestNavigationPoint(preferences[i], used, 7);
    used.push(position.clone());
    const group = new THREE.Group();
    group.name = 'Echo hiding locker ' + (i + 1);
    group.position.copy(position);
    group.rotation.y = rotations[i];
    box(.98,2.15,.78,M.darkWall,new THREE.Vector3(0,1.075,0),group);
    const doorMaterial = mat(i===1?0x33282a:0x292c2e,.92,.12);
    box(.84,1.92,.055,doorMaterial,new THREE.Vector3(0,1.08,.405),group);
    box(.9,.075,.08,M.metal,new THREE.Vector3(0,2.13,.38),group);
    box(.9,.075,.08,M.metal,new THREE.Vector3(0,.07,.38),group);
    box(.065,1.98,.08,M.metal,new THREE.Vector3(-.45,1.08,.38),group);
    box(.065,1.98,.08,M.metal,new THREE.Vector3(.45,1.08,.38),group);
    box(.035,.25,.045,M.trim,new THREE.Vector3(.27,1.0,.45),group);
    const indicator=box(.09,.055,.04,mat(0x721922,.5,.2),new THREE.Vector3(0,1.92,.45),group);
    indicator.material.emissive.set(0x9d1724);
    indicator.material.emissiveIntensity=.45;
    group.userData={targetType:'hidingSpot',name:'EMERGENCY LOCKER',spotIndex:i,indicator};
    scene.add(group);
    interactive.push(group);
    hidingSpots.push(group);
    group.traverse(node=>{
      if(node.isMesh){node.castShadow=false;node.receiveShadow=false;wallVisuals.push(node);}
    });
    fixedBox(1.0,2.16,.82,new THREE.Vector3(position.x,1.08,position.z),group.rotation.y,'hiding-locker');
  }
}
function enterHideSpot(spot) {
  if (!spot || isPlayerHidden) return;
  if (spot.position.distanceTo(camera.position) > 2.25) {
    showMessage('Move closer to the locker first.',1.8);
    return;
  }
  currentHideSpot=spot;
  restoreFlashlightAfterHide=flashlightOn;
  isPlayerHidden=true;
  moveKeys.clear();
  flashlightOn=false;flashlight.visible=false;
  const p=spot.position;
  playerBody.setTranslation({x:p.x,y:.88,z:p.z},true);
  camera.position.set(p.x,1.45,p.z);
  camera.updateMatrixWorld();
  $('hide-overlay')?.classList.remove('hidden');
  showMessage('You fold into the locker. Stay still until the footsteps fade.',3.4);
  cue('click',.05);
}
function leaveHideSpot() {
  if (!isPlayerHidden || !currentHideSpot) return;
  const spot=currentHideSpot;
  const forwardExit=new THREE.Vector3(0,0,1.45).applyAxisAngle(new THREE.Vector3(0,1,0),spot.rotation.y).add(spot.position);
  const rearExit=new THREE.Vector3(0,0,-1.45).applyAxisAngle(new THREE.Vector3(0,1,0),spot.rotation.y).add(spot.position);
  let exit=isBackroomPointClear(forwardExit,.45)?forwardExit:rearExit;
  if(!isBackroomPointClear(exit,.45))exit=nearestNavigationPoint(spot.position);
  isPlayerHidden=false;currentHideSpot=null;
  playerBody.setTranslation({x:exit.x,y:.88,z:exit.z},true);
  camera.position.set(exit.x,1.45,exit.z);
  camera.updateMatrixWorld();
  flashlightOn=restoreFlashlightAfterHide&&battery>.5;
  flashlight.visible=flashlightOn;
  $('hide-overlay')?.classList.add('hidden');
  showMessage('You step back into the corridor. Keep moving.',2.2);
}
function drawBackroomLighting() {
  for(const [r,c,power] of [[1,2,.72],[1,7,.48],[3,5,.42],[5,3,.58],[5,7,.38],[8,2,.46],[8,7,.5]])addLamp(r,c,power);
  // Sparse soundless emergency beacons give orientation without turning the maze into a bright map.
  for(const [r,c] of [[2,1],[2,8],[8,2]]) {
    const p=cellPos(r,c);
    const beacon=new THREE.PointLight(0x9c1825,.14,2.6,2);beacon.position.set(p.x,.28,p.z);scene.add(beacon);
  }
}
async function loadFinalHouse() {
  if(houseGroup)return true;
  const url='/assets/modular_kit_horror_house_104_pieces.glb';
  try {
    const response=await fetch(url,{method:'HEAD'});
    if(!response.ok)return false;
    const gltf=await new GLTFLoader().loadAsync(url);
    houseGroup=new THREE.Group();houseGroup.name='False Home';
    houseGroup.add(gltf.scene);
    houseGroup.updateMatrixWorld(true);
    const bounds=new THREE.Box3().setFromObject(houseGroup),size=bounds.getSize(new THREE.Vector3());
    const scale=4.8/Math.max(.2,size.y);
    houseGroup.scale.setScalar(scale);
    houseGroup.updateMatrixWorld(true);
    const scaledBounds=new THREE.Box3().setFromObject(houseGroup);
    const look=new THREE.Vector3();camera.getWorldDirection(look);look.y=0;
    if(look.lengthSq()<.01)look.set(0,0,-1);look.normalize();
    const target=camera.position.clone().addScaledVector(look,13.5);
    houseGroup.position.x+=target.x-(scaledBounds.min.x+scaledBounds.max.x)/2;
    houseGroup.position.z+=target.z-(scaledBounds.min.z+scaledBounds.max.z)/2;
    houseGroup.position.y-=scaledBounds.min.y;
    houseGroup.visible=true;
    houseGroup.traverse(node=>{if(node.isMesh){node.castShadow=false;node.receiveShadow=false;}});
    scene.add(houseGroup);
    if(gltf.animations?.length){
      houseMixer=new THREE.AnimationMixer(houseGroup);
      const clip=gltf.animations.find(a=>a.name.toLowerCase().includes('front door'))||gltf.animations[0];
      const action=houseMixer.clipAction(clip);
      action.setLoop(THREE.LoopOnce,1);action.clampWhenFinished=true;action.play();
    }
    return true;
  } catch(error) {
    console.warn('Optional house finale model could not be loaded.',error);
    houseGroup=null;houseMixer=null;return false;
  }
}
function navigationSegmentClear(a, b) {
  const dx = b.x - a.x, dz = b.z - a.z;
  const distance = Math.hypot(dx, dz);
  if (distance < .08) return true;
  const dir = new THREE.Vector3(dx / distance, 0, dz / distance);
  const maxHit = distance - .14;
  if (maxHit <= .06) return true;
  navigationRaycaster.set(new THREE.Vector3(a.x, .95, a.z), dir);
  navigationRaycaster.near = .06;
  navigationRaycaster.far = maxHit;
  return navigationRaycaster.intersectObjects(wallVisuals, false).length === 0;
}
function buildBackroomNavigationGraph() {
  navWorldPoints.clear(); navGridLookup.clear();
  const graph = new YUKA.Graph();
  if (!backroomBounds) return graph;
  const spacing = 1.5, margin = .9;
  const minX = backroomBounds.min.x + margin, maxX = backroomBounds.max.x - margin;
  const minZ = backroomBounds.min.z + margin, maxZ = backroomBounds.max.z - margin;
  const columns = Math.floor((maxX - minX) / spacing) + 1;
  const rows = Math.floor((maxZ - minZ) / spacing) + 1;
  for (let iz = 0; iz < rows; iz++) for (let ix = 0; ix < columns; ix++) {
    const point = new THREE.Vector3(minX + ix * spacing, 0, minZ + iz * spacing);
    if (!isBackroomPointClear(point, .76)) continue;
    const id = navWorldPoints.size;
    navWorldPoints.set(id, point); navGridLookup.set(ix + ',' + iz, id);
    graph.addNode(new YUKA.Node(id));
  }
  for (const [key, id] of navGridLookup) {
    const [ix, iz] = key.split(',').map(Number), point = navWorldPoints.get(id);
    for (const [dx, dz] of [[1, 0], [0, 1]]) {
      const nextId = navGridLookup.get((ix + dx) + ',' + (iz + dz));
      if (nextId === undefined) continue;
      const nextPoint = navWorldPoints.get(nextId);
      if (!navigationSegmentClear(point, nextPoint)) continue;
      graph.addEdge(new YUKA.Edge(id, nextId, 1));
      graph.addEdge(new YUKA.Edge(nextId, id, 1));
    }
  }
  console.info('Backrooms navigation built:', navWorldPoints.size, 'walkable nodes');
  return graph;
}
function buildNavigationGraph() {
  navWorldPoints.clear(); navGridLookup.clear();
  if (backroomLoaded && backroomBounds) return buildBackroomNavigationGraph();
  const graph = new YUKA.Graph();
  for (const label of walkable) { const [r,c] = label.split(',').map(Number); graph.addNode(new YUKA.Node(r*COLS+c)); }
  for (const label of walkable) {
    const [r,c] = label.split(',').map(Number), a = r*COLS+c;
    for (const [nr,nc] of [[r+1,c],[r-1,c],[r,c+1],[r,c-1]]) if (openCell(nr,nc)) graph.addEdge(new YUKA.Edge(a,nr*COLS+nc,1));
  }
  return graph;
}
function nearestNode(pos) {
  if (backroomLoaded && navWorldPoints.size) {
    let best = -1, distance = Infinity;
    for (const [id, point] of navWorldPoints) {
      const dx = point.x - pos.x, dz = point.z - pos.z, d = dx * dx + dz * dz;
      if (d < distance) { best = id; distance = d; }
    }
    return best;
  }
  const cell = toCell(pos); if (openCell(cell.row,cell.col)) return cell.row*COLS+cell.col;
  let best=0,dist=Infinity;
  for (const label of walkable) { const [r,c] = label.split(',').map(Number), p=cellPos(r,c), d=p.distanceToSquared(new THREE.Vector3(pos.x,0,pos.z)); if(d<dist){best=r*COLS+c;dist=d;} }
  return best;
}
function nearestNavigationPoint(preferred, excluded = [], minSpacing = 0) {
  if (!backroomLoaded || !navWorldPoints.size) return findSafeEnvironmentPosition(preferred, CELL);
  const minDistanceSq = minSpacing * minSpacing;
  let candidates = [...navWorldPoints.values()].filter(point => excluded.every(other => point.distanceToSquared(other) >= minDistanceSq));
  if (!candidates.length) candidates = [...navWorldPoints.values()];
  let best = null, bestDistance = Infinity;
  for (const point of candidates) {
    const distance = (point.x - preferred.x) ** 2 + (point.z - preferred.z) ** 2;
    if (distance < bestDistance) { best = point; bestDistance = distance; }
  }
  return best ? best.clone() : preferred.clone().setY(0);
}
function findPath(from,to) {
  const a=nearestNode(from), b=nearestNode(to);
  if (a < 0 || b < 0) return [];
  const toPosition = id => backroomLoaded && navWorldPoints.has(id)
    ? navWorldPoints.get(id).clone()
    : cellPos(Math.floor(id/COLS),id%COLS);
  if(a===b) return [toPosition(a)];
  const search=new YUKA.BFS(navGraph,a,b); search.search();
  const path=search.getPath();
  if (backroomLoaded && path.length < 2) return [];
  return path.map(toPosition);
}
function createHunterFallback() {
  enemyFallback = true;
  const skin = new THREE.MeshStandardMaterial({ color:0x101012, roughness:.95, emissive:0x180209, emissiveIntensity:.4 });
  const bone = mat(0x282329,.85), eye = new THREE.MeshStandardMaterial({ color:0xb10c18, emissive:0xff0018, emissiveIntensity:3.5 });
  enemyModel = new THREE.Group();
  const torso = new THREE.Mesh(new THREE.CapsuleGeometry(.28,.72,4,8),skin); torso.position.y=1.03; enemyModel.add(torso);
  const head = new THREE.Mesh(new THREE.SphereGeometry(.235,10,8),bone); head.scale.set(.82,1.12,.9); head.position.set(0,1.66,.03); enemyModel.add(head);
  for (const side of [-1,1]) {
    const arm = new THREE.Mesh(new THREE.CapsuleGeometry(.09,.65,3,6),skin); arm.position.set(side*.37,1.02,.02); arm.rotation.z=-side*.22; enemyModel.add(arm);
    const leg = new THREE.Mesh(new THREE.CapsuleGeometry(.115,.62,3,6),bone); leg.position.set(side*.16,.34,0); enemyModel.add(leg);
    const e = new THREE.Mesh(new THREE.SphereGeometry(.035,7,6),eye); e.position.set(side*.085,1.68,.22); enemyModel.add(e);
  }
}
async function loadOptionalAssets() {
  const loader = new GLTFLoader();
  const tryLoad = async (url) => {
    try {
      const response = await fetch(url, { method: 'HEAD' });
      if (!response.ok) return null;
      return await loader.loadAsync(url);
    } catch { return null; }
  };

  // Prefer the user's animated horror creature, then their rigged character, then the CC0 fallback.
  let assetUrl = '/assets/the_human_deer.glb';
  let gltf = await tryLoad(assetUrl);
  const hasDeer = Boolean(gltf);
  if (!gltf) {
    assetUrl = '/assets/Meshy_AI_Character_output.glb';
    gltf = await tryLoad(assetUrl);
  }
  if (!gltf) {
    assetUrl = '/assets/RobotExpressive.glb';
    gltf = await tryLoad(assetUrl);
  }

  if (gltf) {
    enemyGroup = new THREE.Group();
    enemyModel = gltf.scene;
    enemyAssetName = assetUrl.split('/').pop();
    enemyModel.traverse(node => {
      if (!node.isMesh) return;
      node.castShadow = false;
      node.receiveShadow = false;
      // Keep user-authored textures/materials. Only darken the generic robot fallback.
      if (assetUrl.endsWith('RobotExpressive.glb')) {
        const darken = material => {
          const copy = material.clone();
          if (copy.color) copy.color.set(0x121114);
          return copy;
        };
        node.material = Array.isArray(node.material) ? node.material.map(darken) : darken(node.material);
      }
    });
    enemyModel.updateMatrixWorld(true);
    const bounds = new THREE.Box3().setFromObject(enemyModel);
    const height = Math.max(.1, bounds.max.y - bounds.min.y);
    const targetHeight = hasDeer ? 2.35 : 1.82;
    const scale = targetHeight / height;
    enemyModel.scale.setScalar(scale);
    enemyModel.position.y = -bounds.min.y * scale;
    enemyGroup.add(enemyModel);
    if (gltf.animations?.length) {
      enemyMixer = new THREE.AnimationMixer(enemyModel);
      for (const clip of gltf.animations) enemyClips[clip.name.toLowerCase()] = clip;
      enemyProcedural = false;
    } else {
      // A skinned GLB without clips still gets visible bob, lean, and root motion while moving.
      enemyProcedural = true;
    }
    enemyFallback = false;
  }

  if (!enemyGroup) {
    enemyGroup = new THREE.Group();
    createHunterFallback();
    enemyGroup.add(enemyModel);
    enemyProcedural = true;
    enemyAssetName = 'procedural hunter (asset fallback)';
  }

  // Load the secondary rig independently. It has no embedded clips, so its apparition lunge is procedural.
  const apparitionGltf = await tryLoad('/assets/Meshy_AI_Character_output.glb');
  if (apparitionGltf) {
    apparitionGroup = new THREE.Group();
    apparitionModel = apparitionGltf.scene;
    apparitionModel.traverse(node => { if(node.isMesh){node.castShadow=false;node.receiveShadow=false;} });
    apparitionModel.updateMatrixWorld(true);
    const bounds = new THREE.Box3().setFromObject(apparitionModel);
    const height = Math.max(.1,bounds.max.y-bounds.min.y);
    const scale = 1.82/height;
    apparitionModel.scale.setScalar(scale);
    apparitionModel.position.y = -bounds.min.y*scale;
    apparitionGroup.add(apparitionModel);
    apparitionGroup.visible=false;
    scene.add(apparitionGroup);
  }

  enemyLight = new THREE.PointLight(0xb00b1b,.75,3,2);
  enemyLight.position.set(0,1.5,.14);
  enemyGroup.add(enemyLight);
  scene.add(enemyGroup);
  enemyGroup.position.copy(enemySpawn || cellPos(2,8));
  // Add the licensed CC0 tile as a small, optional dressing piece if its first-run download succeeded.
  try {
    const tileUrl = '/assets/corridor-floor-tile.glb';
    const tileResponse = await fetch(tileUrl, { method: 'HEAD' });
    if (tileResponse.ok) {
      const tileGltf = await loader.loadAsync(tileUrl);
      const tile = tileGltf.scene;
      tile.traverse((node) => {
        if (!node.isMesh) return;
        node.castShadow = false; node.receiveShadow = false;
        const shade = (material) => {
          const copy = material.clone();
          if (copy.color) copy.color.multiplyScalar(0.3);
          if ('roughness' in copy) copy.roughness = 0.96;
          return copy;
        };
        node.material = Array.isArray(node.material) ? node.material.map(shade) : shade(node.material);
      });
      const p = cellPos(9, 5);
      tile.scale.setScalar(CELL / 2);
      tile.position.set(p.x, -0.005, p.z);
      tile.rotation.y = Math.PI / 2;
      scene.add(tile);
    }
  } catch { /* Optional asset: missing or malformed tile never blocks startup. */ }
}
function setupRenderer() {
  renderer = new THREE.WebGLRenderer({canvas:$('game-canvas'),antialias:true,powerPreference:'high-performance',stencil:false});
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio||1,1.25)); renderer.setSize(innerWidth,innerHeight,false);
  renderer.outputColorSpace=THREE.SRGBColorSpace; renderer.toneMapping=THREE.NoToneMapping; renderer.toneMappingExposure=.84;
  scene = new THREE.Scene(); scene.background=new THREE.Color(0x101419); scene.fog=new THREE.FogExp2(0x151a20,.012);
  camera = new THREE.PerspectiveCamera(74,innerWidth/innerHeight,.05,90); camera.position.set(0,1.45,0); scene.add(camera);
  controls = new PointerLockControls(camera,document.body); controls.pointerSpeed=.78; controls.minPolarAngle=.2; controls.maxPolarAngle=Math.PI-.2;
  controls.addEventListener('unlock',()=>{if(state==='playing')pauseRun();});
  camera.add(new THREE.AudioListener());
  scene.add(new THREE.HemisphereLight(0xb9cbd8,0x45413b,1.05),new THREE.AmbientLight(0x9aa5b2,.32));
  // Low-energy local bounce fill improves indirect readability; this is not ray-traced GI.
  const bounce = new THREE.PointLight(0x9aafbd,.38,18,2); bounce.position.set(0,2.65,0); scene.add(bounce);
  flashlight = new THREE.SpotLight(0xe4efff,78,25,Math.PI/7.2,.48,1.35);
  flashlight.castShadow = true; flashlight.shadow.mapSize.set(1024,1024); flashlight.shadow.camera.near=.15; flashlight.shadow.camera.far=26; flashlight.shadow.bias=-.00008; flashlight.shadow.normalBias=.025;
  flashlight.position.set(0,-.04,.05); flashlightTarget=new THREE.Object3D(); flashlightTarget.position.set(0,-.03,-1);
  camera.add(flashlight,flashlightTarget); flashlight.target=flashlightTarget;
  // Lightweight camera-attached scattering volume makes the flashlight beam visible in hospital haze.
  const beamMaterial = new THREE.ShaderMaterial({
    transparent:true, depthWrite:false, side:THREE.DoubleSide, blending:THREE.AdditiveBlending,
    uniforms:{ beamColor:{value:new THREE.Color(0x9fb8c9)}, beamOpacity:{value:.075} },
    vertexShader:'varying vec2 vUv; varying float vDepth; void main(){vUv=uv;vec4 mv=modelViewMatrix*vec4(position,1.0);vDepth=-mv.z;gl_Position=projectionMatrix*mv;}',
    fragmentShader:'uniform vec3 beamColor; uniform float beamOpacity; varying vec2 vUv; varying float vDepth; void main(){float edge=smoothstep(0.0,0.32,vUv.x)*smoothstep(0.0,0.32,1.0-vUv.x);float fade=smoothstep(0.0,0.12,vUv.y)*(1.0-smoothstep(0.78,1.0,vUv.y));float depthFade=1.0-smoothstep(2.0,9.0,vDepth);float a=edge*fade*depthFade*beamOpacity;if(a<0.002)discard;gl_FragColor=vec4(beamColor,a);}'
  });
  flashlightVolume = new THREE.Mesh(new THREE.CylinderGeometry(.08,.72,7.2,24,1,true),beamMaterial);
  flashlightVolume.rotation.x=Math.PI/2; flashlightVolume.position.set(0,0,-3.7); camera.add(flashlightVolume);
  // Retain the existing CSS grain/vignette and add depth-aware SSAO plus explicit ACES output.
  composer = new EffectComposer(renderer,{multisampling:0,frameBufferType:THREE.HalfFloatType});
  composer.addPass(new RenderPass(scene,camera));
  normalPass = new NormalPass(scene,camera,{resolutionScale:.5});
  composer.addPass(normalPass);
  ssaoEffect = new SSAOEffect(camera,normalPass.texture,{blendFunction:BlendFunction.MULTIPLY,samples:8,rings:3,radius:.16,intensity:1.15,bias:.025,resolutionScale:.5,luminanceInfluence:.72});
  composer.addPass(new EffectPass(camera,ssaoEffect));
  toneMappingEffect = new ToneMappingEffect({mode:ToneMappingMode.ACES_FILMIC});
  composer.addPass(new EffectPass(camera,toneMappingEffect));
  composer.setSize(innerWidth,innerHeight);
  window.addEventListener('resize',onResize);
}
function onResize(){if(!camera||!renderer)return;camera.aspect=innerWidth/innerHeight;camera.updateProjectionMatrix();renderer.setSize(innerWidth,innerHeight,false);composer?.setSize(innerWidth,innerHeight);}
function setupPhysics() {
  world = new RAPIER.World({x:0,y:-15.5,z:0}); world.timestep=1/60;
  const floor=world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0,-.24,0));
  world.createCollider(RAPIER.ColliderDesc.cuboid(COLS*CELL/2,.12,ROWS*CELL/2),floor);
  const start=cellPos(9,5);
  playerBody=world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(start.x,.88,start.z));
  playerCollider=world.createCollider(RAPIER.ColliderDesc.capsule(.58,.29),playerBody);
  kcc=world.createCharacterController(.03); kcc.setApplyImpulsesToDynamicBodies(false); kcc.setSlideEnabled(true); kcc.setMaxSlopeClimbAngle(Math.PI/4.2);
}
function initAudio() {
  if(audioReady)return;
  try {
    const listener=camera.children.find(c=>c.isAudioListener); audioContext=listener?.context; if(!audioContext)return;
    masterGain=audioContext.createGain(); masterGain.gain.value=.2; masterGain.connect(listener.getInput());
    const droneGain=audioContext.createGain(); droneGain.gain.value=.055; droneGain.connect(masterGain);
    [48.5,50.1].forEach((hz,i)=>{const osc=audioContext.createOscillator(),gain=audioContext.createGain();osc.type=i?'triangle':'sine';osc.frequency.value=hz;gain.gain.value=i?.1:.2;osc.connect(gain).connect(droneGain);osc.start();});
    audioReady=true;
  } catch { /* Sound is an enhancement; it is not needed to complete the game. */ }
}
function cue(type,volume=.12) {
  if(!audioReady||!audioContext)return;
  try {
    const profiles={pickup:[680,420,.17,'triangle'],door:[92,34,.75,'sawtooth'],step:[77,38,.12,'sine'],heartbeat:[58,41,.24,'sine'],sting:[230,28,.8,'sawtooth'],click:[960,410,.045,'square']};
    const [start,end,duration,wave]=profiles[type]||profiles.click,now=audioContext.currentTime;
    const osc=audioContext.createOscillator(),gain=audioContext.createGain();
    osc.type=wave;osc.frequency.setValueAtTime(start,now);osc.frequency.exponentialRampToValueAtTime(Math.max(1,end),now+duration);
    gain.gain.setValueAtTime(.0001,now);gain.gain.exponentialRampToValueAtTime(volume,now+.012);gain.gain.exponentialRampToValueAtTime(.0001,now+duration);
    osc.connect(gain).connect(masterGain);osc.start(now);osc.stop(now+duration+.03);
  }catch{/* Ignore unsupported Web Audio paths. */}
}
function showMessage(text,seconds=2.8){const el=$('message');el.textContent=text;el.classList.remove('hidden');messageTimer=seconds;}
function setThreat(value) {
  threat=THREE.MathUtils.clamp(value,0,1); $('threat-indicator').classList.toggle('visible',threat>.15);
  $('vignette').style.background='radial-gradient(ellipse at center, transparent 26%, rgba(0,0,0,'+(0.28+threat*.48)+') 76%, rgba(24,0,3,'+(threat*.48)+') 130%)';
}
function updateHud() {
  $('battery-number').textContent=Math.ceil(battery)+'%'; $('battery-fill').style.width=battery+'%'; $('battery-fill').style.background=battery<22?'#bd343b':'#c4bca6';
  const count=signalStations.filter(item=>item.userData.activated).length;
  [...$('signal-pips').children].forEach((pip,i)=>pip.classList.toggle('filled',i<count));
  $('objective-text').textContent=isPlayerHidden?'HIDDEN // HOLD STILL':count<3?'Synchronize echo relays ('+count+'/3)':'Return to the inversion receiver';
  const cell=toCell(camera.position);let zone='CENTRAL CORRIDOR';
  if(cell.row>=8&&cell.col>=4)zone='MAIN RECEPTION';
  else if(cell.row<=2&&cell.col<=4)zone='WARD A';
  else if(cell.row<=2&&cell.col>=6)zone='WARD B';
  else if(cell.row>=3&&cell.row<=4&&cell.col>=3&&cell.col<=7)zone='SURGERY';
  else if(cell.row>=7&&cell.col<=3)zone='B2 SERVICE ACCESS';
  else if(cell.row>=7&&cell.col>=5)zone='ECHO RESEARCH';
  $('location-label').textContent=enemyMode==='CHASE'?'ST. AGNES / MOVEMENT DETECTED':'ST. AGNES / '+zone;
}
function startRun() {
  if(!world||!controls)return;
  state='playing';elapsed=0;nextHospitalEvent=38;hospitalEventCount=0;hospitalEventCooldown=0;battery=100;flashlightOn=true;flashlight.visible=true;if(flashlightVolume)flashlightVolume.visible=true;exitOpen=false;finaleActive=false;finaleClock=0;enemyMode='LURK';threat=0;searchClock=0;pathClock=0;verticalSpeed=0;bob=0;footstep=0;apparitionActive=false;apparitionClock=0;nextApparitionAt=32;isPlayerHidden=false;currentHideSpot=null;$('hide-overlay')?.classList.add('hidden');
  if(apparitionGroup)apparitionGroup.visible=false;
  if(houseGroup){scene.remove(houseGroup);houseGroup=null;houseMixer=null;}
  for(const door of hospitalDoors)setHospitalDoorState(door,true);
  for(const station of signalStations){
    station.userData.activated=false;station.userData.panel.material.emissiveIntensity=.12;station.userData.panel.material.color.set(0x4a151b);
    station.userData.orb.material.emissiveIntensity=.5;station.userData.orb.material.color.set(0x8c2026);
    station.userData.glow.intensity=.24;station.userData.ring.material=M.metal;
  }
  if(receiverConsole){receiverConsole.userData.screenMaterial.emissiveIntensity=.36;receiverConsole.userData.glow.intensity=.28;receiverConsole.userData.buttonMaterial.emissiveIntensity=.22;}
  const start=(playerSpawn || cellPos(9,5)).clone();playerBody.setTranslation({x:start.x,y:.88,z:start.z},true);
  enemyGroup.position.copy(enemySpawn || cellPos(2,8));enemyPath=[];enemyPathIndex=0;patrolTarget=null;lastKnown.copy(start);
  $('title-screen').classList.add('hidden');$('pause-screen').classList.add('hidden');$('end-screen').classList.add('hidden');$('hud').classList.remove('hidden');$('interaction-prompt').classList.add('hidden');
  updateHud();initAudio();controls.lock();showMessage('Do not escape. Break the broadcast before it learns your name.',4.5);
}
function pauseRun(){if(state!=='playing')return;state='paused';$('pause-screen').classList.remove('hidden');$('hud').classList.add('hidden');}
function resumeRun(){state='playing';$('pause-screen').classList.add('hidden');$('hud').classList.remove('hidden');controls.lock();}
function endRun(won) {
  if(state==='won'||state==='lost')return;state=won?'won':'lost';controls.unlock();$('hud').classList.add('hidden');$('pause-screen').classList.add('hidden');$('end-screen').classList.remove('hidden');
  $('end-eyebrow').textContent=won?'ST. AGNES // DISCHARGE PAPERS':'ST. AGNES // INCIDENT REPORT';
  $('end-title').textContent=won?'YOU GOT OUT.':'PATIENT NOT FOUND.';
  $('end-copy').textContent=won?'The receiver accepts the inversion. The hospital goes silent. Then a front door opens at the end of the sealed ward corridor. The monitor prints: SUBJECT 09 HAS BEEN COPIED. The intercom speaks in your voice, from somewhere behind you: “Welcome home.”':'The Attendant reaches you. The intercom announces: “Subject 09 returned to containment.” A monitor begins beeping beneath the silence.';
  cue(won?'door':'sting',won?.12:.3);
}
function toggleFlashlight(){if(state!=='playing')return;if(battery<=.5){flashlightOn=false;flashlight.visible=false;if(flashlightVolume)flashlightVolume.visible=false;showMessage('The flashlight battery is dead.',1.8);cue('click');return;}flashlightOn=!flashlightOn;flashlight.visible=flashlightOn;if(flashlightVolume)flashlightVolume.visible=flashlightOn;cue('click',.08);}
function interact(target) {
  if(!target)return;
  const data=target.userData||{};
  if(data.targetType==='hidingSpot'){if(isPlayerHidden)leaveHideSpot();else enterHideSpot(target);return;}
  if(data.targetType==='door'){
    const door=hospitalDoors[data.doorIndex];
    if(door){setHospitalDoorState(door,!door.open);showMessage(door.name+(door.open?' opened.':' closed.'),1.8);cue('door',.07);emitHunterNoise(camera.position,1.8);}
    return;
  }
  if(data.targetType==='station'){
    if(data.activated){showMessage(data.name+' is already synchronized. It is still listening.',2.6);return;}
    data.activated=true;
    data.panel.material.color.set(0x6f2029);data.panel.material.emissiveIntensity=1.6;
    data.orb.material.color.set(0xf03a48);data.orb.material.emissiveIntensity=3.2;
    data.glow.color.set(0xe51d31);data.glow.intensity=1.25;
    data.ring.material=new THREE.MeshStandardMaterial({color:0xb73842,emissive:0x67111b,emissiveIntensity:.9,metalness:.55,roughness:.3});
    cue('pickup',.22);
    setThreat(Math.max(threat,.18+signalStations.filter(item=>item.userData.activated).length*.17));
    const count=signalStations.filter(item=>item.userData.activated).length;
    showMessage(count<3?data.phase+' synchronized. Something just learned where you are.':'All three relays are live. Return to the receiver and invert the signal.',4.2);
    if(count===3){enemyMode='CHASE';lastKnown.copy(camera.position);planPath(camera.position);pathClock=0;cue('sting',.48);}
    updateHud();return;
  }
  if(data.targetType==='receiver'){
    const count=signalStations.filter(item=>item.userData.activated).length;
    if(count<3){showMessage('INVERSION DENIED. Echo relays active: '+count+'/3. The system will not accept a partial signal.',3.4);cue('click',.08);return;}
    beginFinale();return;
  }
  if(data.targetType==='note'){showMessage('THE LAST HANDWRITTEN NOTE: “It is not inside the house. The house is how it gets inside you.”',5.5);cue('pickup',.1);}
}
function findInteraction() {
  nearestInteractable=null;$('interaction-prompt').classList.add('hidden');$('crosshair').classList.remove('active');
  if(state!=='playing')return;
  if(isPlayerHidden && currentHideSpot){nearestInteractable=currentHideSpot;$('interaction-text').textContent='Leave hiding place';$('interaction-prompt').classList.remove('hidden');return;}
  raycaster.setFromCamera(new THREE.Vector2(0,0),camera);raycaster.far=3.0;
  const roots=interactive.filter(o=>o.visible),hits=raycaster.intersectObjects(roots,true);
  for(const hit of hits){
    let root=hit.object;
    while(root&&root!==scene&&root.userData?.targetType===undefined)root=root.parent;
    if(root&&root.userData?.targetType!==undefined){nearestInteractable=root;const type=root.userData.targetType;$('interaction-text').textContent=type==='station'?(root.userData.activated?'Inspect '+root.userData.name:'Synchronize '+root.userData.name):type==='receiver'?'Invert the signal':type==='note'?'Read the note':type==='hidingSpot'?'Hide in locker':type==='door'?(hospitalDoors[root.userData.doorIndex]?.open?'Close fire door':'Open fire door'):'Interact';$('interaction-prompt').classList.remove('hidden');$('crosshair').classList.add('active');break;}
  }
  if(!nearestInteractable){
    const pos=camera.position;
    const close=interactive.find(item=>item.visible&&item.position.distanceTo(pos)<2.1&&['station','receiver','note','hidingSpot','door'].includes(item.userData?.targetType));
    if(close){nearestInteractable=close;const type=close.userData.targetType;$('interaction-text').textContent=type==='station'?(close.userData.activated?'Inspect '+close.userData.name:'Synchronize '+close.userData.name):type==='receiver'?'Invert the signal':type==='note'?'Read the note':type==='door'?(hospitalDoors[close.userData.doorIndex]?.open?'Close fire door':'Open fire door'):'Hide in locker';$('interaction-prompt').classList.remove('hidden');}
  }
}
function handleInput(dt) {
  if(isPlayerHidden && currentHideSpot){camera.position.set(currentHideSpot.position.x,1.45,currentHideSpot.position.z);camera.updateMatrixWorld();findInteraction();if(messageTimer>0){messageTimer-=dt;if(messageTimer<=0)$('message').classList.add('hidden');}updateHud();return;}
  const running=moveKeys.has('ShiftLeft')||moveKeys.has('ShiftRight');
  const speed=running?5.25:3.05;
  const x=Number(moveKeys.has('KeyD'))-Number(moveKeys.has('KeyA')),z=Number(moveKeys.has('KeyW'))-Number(moveKeys.has('KeyS'));
  camera.getWorldDirection(forward);forward.y=0;forward.normalize();right.crossVectors(forward,camera.up).normalize();
  move.set(0,0,0);if(z)move.addScaledVector(forward,z);if(x)move.addScaledVector(right,x);if(move.lengthSq()>1)move.normalize();
  const current=playerBody.translation();verticalSpeed-=15.5*dt;if(current.y<.89&&verticalSpeed<0)verticalSpeed=0;
  const desired={x:move.x*speed*dt,y:verticalSpeed*dt,z:move.z*speed*dt};
  lastDesired = { x: desired.x, y: desired.y, z: desired.z };
  kcc.computeColliderMovement(playerCollider,desired);const actual=kcc.computedMovement();
  lastActual = { x: actual.x, y: actual.y, z: actual.z };
  playerBody.setNextKinematicTranslation({x:current.x+actual.x,y:Math.max(.88,current.y+actual.y),z:current.z+actual.z});
  const moving=move.lengthSq()>.01;
  if(moving){bob+=dt*(running?13:8);footstep+=dt;if(footstep>(running?.34:.5)){footstep=0;cue('step',running?.11:.06);}if(running&&Math.random()<dt*.12){lastKnown.set(current.x,0,current.z);emitHunterNoise(new THREE.Vector3(current.x,0,current.z),1.15);}}
  else{bob*=.92;footstep=0;}
  const t=playerBody.translation();camera.position.set(t.x,t.y+.57+(moving?Math.sin(bob)*(running?.045:.022):0),t.z);camera.updateMatrixWorld();
  if(flashlightOn&&battery>0){battery=Math.max(0,battery-dt*.105);flashlight.intensity=62*(battery<16?.63+Math.sin(elapsed*17)*.18:1);if(battery<=0){flashlightOn=false;flashlight.visible=false;showMessage('The flashlight sputters out.',2);cue('click',.08);}}
  findInteraction();if(messageTimer>0){messageTimer-=dt;if(messageTimer<=0)$('message').classList.add('hidden');}updateHud();
}
function canSeePlayer() {
  const origin=enemyGroup.position.clone();origin.y+=1.35;const target=camera.position.clone(),delta=target.clone().sub(origin),dist=delta.length();
  if(dist>15)return false;
  raycaster.set(origin,delta.normalize());raycaster.far=dist-.4;return raycaster.intersectObjects(wallVisuals,false).length===0;
}
function planPath(target){enemyPath=findPath(enemyGroup.position,target);enemyPathIndex=backroomLoaded?0:(enemyPath.length>1?1:0);}
function choosePatrol() {
  if (backroomLoaded && navWorldPoints.size) {
    const here = enemyGroup.position;
    const candidates = [...navWorldPoints.values()].filter(point => {
      const d = Math.hypot(point.x - here.x, point.z - here.z);
      return d >= 5.5 && d <= 18;
    });
    patrolTarget = candidates.length ? candidates[Math.floor(Math.random() * candidates.length)].clone() : null;
    if (patrolTarget) planPath(patrolTarget);
    return;
  }
  const spots=[[1,2],[1,7],[3,5],[5,2],[5,8],[8,7],[3,6],[7,6]].filter(([r,c])=>openCell(r,c));
  const at=toCell(enemyGroup.position),choices=spots.filter(([r,c])=>r!==at.row||c!==at.col),spot=choices[Math.floor(Math.random()*choices.length)]||[5,5];
  patrolTarget=cellPos(spot[0],spot[1]);planPath(patrolTarget);
}
function currentHunterWaypoint(fallbackTarget) {
  if (backroomLoaded) return enemyPath[enemyPathIndex] || null;
  return enemyPath[enemyPathIndex] || fallbackTarget;
}
function moveHunterToward(target,speed,dt) {
  if(!target)return;
  const offset=target.clone().sub(enemyGroup.position);offset.y=0;const dist=offset.length();
  if(dist<.3){enemyPathIndex++;return;}
  offset.normalize();
  const step=Math.min(dist,speed*dt);
  const candidate=enemyGroup.position.clone().addScaledVector(offset,step);
  // Guard every short movement against the visible hospital walls and furniture.
  // This is required for the procedural hospital too, not only imported legacy geometry.
  if(!navigationSegmentClear(enemyGroup.position,candidate) || !isHospitalPointClear(candidate,.5) ||
     (backroomLoaded && !isBackroomPointClear(candidate,.5))) {
    pathClock=0;
    return;
  }
  enemyGroup.position.copy(candidate);enemyGroup.position.y=0;
  enemyGroup.rotation.y=Math.atan2(-offset.x,-offset.z);
  const sprinting=enemyMode==='CHASE';
  if(enemyModel){
    enemyModel.rotation.z=Math.sin(elapsed*(sprinting?14:5.2))*(sprinting?.045:.015);
    if(enemyProcedural){
      enemyModel.rotation.x=Math.sin(elapsed*(sprinting?11:5.2))*(sprinting?.035:.025);
      enemyModel.position.y=Math.sin(elapsed*(sprinting?15:7))*(sprinting?.065:.04);
    }
  }
}
function animateEnemyClip(name) {
  if(!enemyMixer)return;const found=Object.keys(enemyClips).find(n=>n.includes(name))||Object.keys(enemyClips).find(n=>n.includes('idle'))||Object.keys(enemyClips)[0];if(!found)return;
  const action=enemyMixer.clipAction(enemyClips[found]);if(enemyMixer._activeAction===action)return;const old=enemyMixer._activeAction;if(old)old.fadeOut(.2);action.reset().fadeIn(.2).play();enemyMixer._activeAction=action;
}
function emitHunterNoise(position,strength=1) {
  if(!position||!enemyGroup||enemyMode==='CHASE')return false;
  const source=position.clone();source.y=0;
  const radius=12+Math.min(2.5,strength)*7;
  if(enemyGroup.position.distanceTo(source)>radius)return false;
  hunterNoiseTarget.copy(source);
  hunterNoiseClock=Math.max(hunterNoiseClock,2.8+strength*.8);
  hunterNoiseStrength=Math.max(hunterNoiseStrength,strength);
  return true;
}
function updateEnemy(dt) {
  if(!enemyGroup)return;
  if(hunterNoiseClock>0){
    hunterNoiseClock=Math.max(0,hunterNoiseClock-dt);
    if(enemyMode!=='CHASE'){
      lastKnown.copy(hunterNoiseTarget);
      enemyMode='SEARCH';searchClock=0;pathClock=0;
      hunterNoiseClock=0;
    }
  }
  const player=camera.position.clone();player.y=0;const distance=enemyGroup.position.distanceTo(player),sees=canSeePlayer();
  const facing=flashlightOn&&battery>0&&distance<10&&camera.getWorldDirection(direction)&&direction.dot(enemyGroup.position.clone().sub(camera.position).normalize())>.89;
  if(distance<1.22&&!isPlayerHidden){endRun(false);return;}
  if(!isPlayerHidden&&sees&&(distance<12||(moveKeys.has('ShiftLeft')||moveKeys.has('ShiftRight'))&&distance<17)){if(enemyMode!=='CHASE'){enemyMode='CHASE';cue('sting',.22);showMessage('RUN. IT HAS SEEN YOU.',2.2);}lastKnown.copy(player);searchClock=0;}
  else if(enemyMode==='CHASE'){enemyMode='SEARCH';searchClock=0;planPath(lastKnown);}
  if(facing&&distance<5.2)threat=Math.max(threat,.72);pathClock-=dt;
  if(enemyMode==='LURK'){
    if(!patrolTarget||enemyPathIndex>=enemyPath.length||pathClock<=0){choosePatrol();pathClock=2.4+Math.random()*1.5;}
    moveHunterToward(currentHunterWaypoint(patrolTarget),1.35,dt);
    setThreat(distance<10?Math.max(threat*.98,(10-distance)/15):Math.max(0,threat-dt*.12));
  }else if(enemyMode==='CHASE'){
    if(pathClock<=0){planPath(player);pathClock=.48;}
    moveHunterToward(currentHunterWaypoint(player),facing?3.15:5.85,dt);setThreat(Math.min(1,threat+dt*.8));
    heartbeatClock+=dt;if(distance<5&&heartbeatClock>1.05){heartbeatClock=0;cue('heartbeat',threat*.17);}
  }else{
    searchClock+=dt;if(pathClock<=0){planPath(lastKnown);pathClock=.85;}
    moveHunterToward(currentHunterWaypoint(lastKnown),2.25,dt);setThreat(Math.max(0,threat-dt*.13));
    if(searchClock>4.3||enemyGroup.position.distanceTo(lastKnown)<1){enemyMode='LURK';patrolTarget=null;pathClock=0;}
  }
  if(enemyMixer){animateEnemyClip(enemyMode==='CHASE'?'running':enemyMode==='LURK'?'walking':'walking');enemyMixer.timeScale=enemyMode==='CHASE'?2.05:enemyMode==='SEARCH'?1.2:.92;enemyMixer.update(dt);}
  if(enemyLight)enemyLight.intensity=enemyMode==='CHASE'?1.35:.6;
}
function updateApparition(dt) {
  if (!apparitionGroup || state !== 'playing') return;
  const player = camera.position.clone();
  player.y = 0;

  if (!apparitionActive) {
    if (elapsed < nextApparitionAt || enemyMode === 'CHASE') return;
    if (enemyGroup && enemyGroup.position.distanceTo(player) < 8) {
      nextApparitionAt = elapsed + 3.5;
      return;
    }
    const forward = new THREE.Vector3();
    camera.getWorldDirection(forward);
    forward.y = 0;
    if (forward.lengthSq() < .01) return;
    forward.normalize();
    apparitionGroup.position.copy(player).addScaledVector(forward, 4.15);
    apparitionGroup.position.y = 0;
    apparitionGroup.rotation.y = Math.atan2(-forward.x, -forward.z);
    apparitionGroup.scale.setScalar(.92);
    apparitionGroup.visible = true;
    apparitionActive = true;
    apparitionClock = .72;
    nextApparitionAt = elapsed + 62 + Math.random() * 23;
    cue('sting', .9);
    setThreat(Math.max(threat, .86));
    return;
  }

  apparitionClock -= dt;
  const toPlayer = player.clone().sub(apparitionGroup.position);
  toPlayer.y = 0;
  const distance = toPlayer.length();
  if (distance > .05) {
    toPlayer.normalize();
    apparitionGroup.position.addScaledVector(toPlayer, Math.min(distance, 6.6 * dt));
    apparitionGroup.rotation.y = Math.atan2(-toPlayer.x, -toPlayer.z);
  }
  const lungeProgress = THREE.MathUtils.clamp(1 - apparitionClock / .72, 0, 1);
  apparitionGroup.scale.setScalar(.92 + lungeProgress * .28);
  if (distance < .82 || apparitionClock <= 0) {
    apparitionGroup.visible = false;
    apparitionActive = false;
    apparitionGroup.scale.setScalar(.92);
  }
}
function updateSignalStationMotion() {
  for (const station of signalStations) {
    if (!station.visible) continue;
    const phase = station.userData.phaseOffset || 0;
    station.userData.orb.rotation.y += .012;
    station.userData.orb.position.y = 1.38 + Math.sin(elapsed * 1.7 + phase) * .045;
    station.userData.ring.rotation.z = Math.sin(elapsed * .55 + phase) * .09;
    if (!station.userData.activated) station.userData.glow.intensity = .18 + (Math.sin(elapsed * 2.2 + phase) + 1) * .035;
  }
}
function flicker(dt) {
  for(const lamp of lamps){lamp.clock+=dt;const broken=Math.sin(lamp.clock*2.7)>.94||Math.sin(lamp.clock*1.4)<-.97;lamp.light.intensity=broken?.08:lamp.base*(.82+Math.sin(lamp.clock*1.8)*.12);lamp.tube.material.emissiveIntensity=broken?.06:.55+lamp.base*.45;}
}
function triggerHospitalEvent(force = false) {
  if(state!=='playing'||finaleActive||enemyMode==='CHASE'||hospitalEventCooldown>0)return false;
  hospitalEventCount++;
  hospitalEventCooldown=18;
  const events=[
    {message:'NURSE STATION: PLEASE RETURN TO YOUR ROOM.',sound:'sting'},
    {message:'A trolley wheel turns somewhere behind you.',sound:'door'},
    {message:'The PA clicks on. No voice follows.',sound:'click'},
    {message:'A patient call bell rings twice. Then stops.',sound:'heartbeat'},
  ];
  const event=events[(hospitalEventCount-1)%events.length];
  showMessage(event.message,3.2);
  cue(event.sound,event.sound==='sting'?.16:.1);
  // Brief local power fluctuation, never a permanent lighting change.
  for(const lamp of lamps){
    lamp.light.intensity=Math.max(.04,lamp.base*.12);
    lamp.tube.material.emissiveIntensity=.08;
  }
  nextHospitalEvent=elapsed+(force?0:42+Math.random()*24);
  return true;
}
function updateHospitalEvents(dt) {
  if(state!=='playing'||finaleActive)return;
  hospitalEventCooldown=Math.max(0,hospitalEventCooldown-dt);
  if(elapsed>=nextHospitalEvent&&enemyMode!=='CHASE')triggerHospitalEvent();
}
function beginFinale() {
  if(finaleActive||state!=='playing')return;
  finaleActive=true;finaleClock=0;
  receiverConsole.userData.screenMaterial.emissiveIntensity=2.4;
  receiverConsole.userData.buttonMaterial.emissiveIntensity=2.5;
  receiverConsole.userData.glow.intensity=2;
  enemyMode='CHASE';setThreat(1);cue('sting',.9);
  showMessage('SIGNAL INVERTED. Do not turn around. Something is opening your front door.',5.5);
  loadFinalHouse();
}
function updateDoor(dt) {
  if(!finaleActive)return;
  finaleClock+=dt;
  if(houseMixer)houseMixer.update(dt);
  if(finaleClock>6.5)endRun(true);
}
async function initialise() {
  $('loading-screen').classList.remove('hidden');
  setupRenderer();await RAPIER.init();setupPhysics();
  // Canonical setting: St. Agnes Hospital. The legacy Backrooms loader is intentionally bypassed.
  backroomLoaded=false;
  navGraph=buildNavigationGraph();
  playerSpawn=cellPos(9,5); enemySpawn=cellPos(2,8);
  drawHospital();
  buildHidingSpots();
  buildSignalStations();buildReceiverConsole();
  await loadOptionalAssets();
  $('loading-screen').classList.add('hidden');
  gameReady = true;
}
$('start-button').addEventListener('click',()=>startRun());
$('resume-button').addEventListener('click',()=>resumeRun());
$('restart-button').addEventListener('click',()=>startRun());
$('play-again-button').addEventListener('click',()=>startRun());
document.addEventListener('keydown',e=>{if(['KeyW','KeyA','KeyS','KeyD','ShiftLeft','ShiftRight'].includes(e.code))moveKeys.add(e.code);if(e.code==='KeyF'&&!e.repeat)toggleFlashlight();if(e.code==='KeyE'&&!e.repeat&&state==='playing')interact(nearestInteractable);if(e.code==='Escape'&&state==='playing'&&!controls?.isLocked)pauseRun();});
document.addEventListener('keyup',e=>moveKeys.delete(e.code));
initialise().catch(error=>{initializationError=error?.stack||String(error);console.error('Hollow Ward initialisation failed.',error);$('loading-screen').classList.add('hidden');$('title-screen').classList.remove('hidden');const card=document.querySelector('.story-card');if(card)card.insertAdjacentHTML('beforeend','<p style="color:#d56b70">Initialisation failed. Check WebGL support and run npm install before starting the game.</p>');});
if (import.meta.env.DEV || new URLSearchParams(window.location.search).has('smokeTest')) {
  Object.defineProperty(window, '__HOLLOW_WARD__', { configurable: true, value: {
    get ready() { return gameReady && Boolean(scene && world && controls && kcc && enemyGroup) && $('loading-screen').classList.contains('hidden'); },
    get frameCount() { return frameCount; },
    stepForTest(frames = 60) {
      const count = Math.max(1, Math.min(300, Math.floor(frames)));
      const dt = 1 / 60;
      for (let i = 0; i < count; i++) {
        if (state !== 'playing') break;
        handleInput(dt);
        world.timestep = dt;
        world.step();
      }
      const t = playerBody.translation();
      camera.position.set(t.x, t.y + .57, t.z);
      camera.updateMatrixWorld();
      return this.playerPosition;
    },
    get state() { return state; },
    get error() { return initializationError; },
    get playerPosition() { if (!playerBody) return null; const p = playerBody.translation(); return { x: p.x, y: p.y, z: p.z }; },
    get inputKeys() { return Array.from(moveKeys); },
    get desiredMovement() { return { ...lastDesired }; },
    get actualMovement() { return { ...lastActual }; },
    get pointerLocked() { return Boolean(controls?.isLocked); },
    get collisions() { if (!kcc) return 0; return kcc.numComputedCollisions(); },
    get facing() { if (!camera) return null; return camera.getWorldDirection(new THREE.Vector3()).toArray(); },
    get monsterAsset() { return enemyAssetName; },
    get monsterHasAnimation() { return Boolean(enemyMixer); },
    get apparitionVisible() { return Boolean(apparitionGroup?.visible); },
    get backroomLoaded() { return backroomLoaded; },
    get environment() { return 'st-agnes-hospital'; },
    get finaleActive() { return finaleActive; },
    get hospitalEventCount() { return hospitalEventCount; },
    triggerHospitalEventForTest() { return triggerHospitalEvent(true); },
    get relayCount() { return signalStations.filter(item=>item.userData.activated).length; },
    get hospitalDoorCount() { return hospitalDoors.length; },
    get hospitalDoorStates() { return hospitalDoors.map(door=>door.open); },
    toggleHospitalDoorForTest(index) { const door=hospitalDoors[index];if(!door)return false;setHospitalDoorState(door,!door.open);return door.open; },
    activateRelayForTest(index) { const station=signalStations[index];if(!station)return false;interact(station);return station.userData.activated; },
    activateReceiverForTest() { interact(receiverConsole);return finaleActive; },
    get enemyPosition() { return enemyGroup ? {x:enemyGroup.position.x,y:enemyGroup.position.y,z:enemyGroup.position.z} : null; },
    get enemyMode() { return enemyMode; },
    emitNoiseForTest(strength=1.5) { const ok=emitHunterNoise(enemyGroup.position,strength);if(ok)updateEnemy(1/60);return {ok,mode:enemyMode}; },
    get hidden() { return isPlayerHidden; },
    get hidingSpotCount() { return hidingSpots.length; },
    get navigationNodeCount() { return backroomLoaded ? navWorldPoints.size : walkable.size; },
    startHunterTestChase() {
      const player=camera.position.clone();player.y=0;
      if(backroomLoaded&&navWorldPoints.size){
        const candidates=[...navWorldPoints.values()].map(point=>({point,distance:Math.hypot(point.x-player.x,point.z-player.z)})).filter(item=>item.distance>=5&&item.distance<=10).sort((a,b)=>Math.abs(a.distance-7.5)-Math.abs(b.distance-7.5));
        for(const item of candidates){enemyGroup.position.copy(item.point);if(canSeePlayer())break;}
      }
      const visible=canSeePlayer();
      enemyMode='CHASE';lastKnown.copy(camera.position);planPath(camera.position);pathClock=0;
      return {mode:enemyMode,pathLength:enemyPath.length,startDistance:enemyGroup.position.distanceTo(player),visible};
    },
    advanceHunterForTest(frames=30) { const count=Math.max(1,Math.min(180,Math.floor(frames))),dt=1/60;for(let i=0;i<count;i++){if(state!=='playing')break;updateEnemy(dt);}return this.enemyPosition; },
    prepareHideTest(index=0) { if(!hidingSpots[index])return false;const spot=hidingSpots[index],p=nearestNavigationPoint(spot.position);playerBody.setTranslation({x:p.x,y:.88,z:p.z},true);camera.position.set(p.x,1.45,p.z);camera.updateMatrixWorld();nearestInteractable=spot;return {x:p.x,y:p.y,z:p.z}; },
    get enemyPosition() { return enemyGroup ? {x:enemyGroup.position.x,y:enemyGroup.position.y,z:enemyGroup.position.z} : null; },
    get enemyMode() { return enemyMode; },
    get hidden() { return isPlayerHidden; },
    get hidingSpotCount() { return hidingSpots.length; },
    get navigationNodeCount() { return backroomLoaded ? navWorldPoints.size : walkable.size; },
    startHunterTestChase() { enemyMode='CHASE';lastKnown.copy(camera.position);planPath(camera.position);pathClock=0;return {mode:enemyMode,pathLength:enemyPath.length}; },
    advanceHunterForTest(frames=30) { const count=Math.max(1,Math.min(180,Math.floor(frames))),dt=1/60;for(let i=0;i<count;i++){if(state!=='playing')break;updateEnemy(dt);}return this.enemyPosition; },
  }});
}
function animate() {
  requestAnimationFrame(animate);frameCount++;const dt=Math.min(clock.getDelta(),.1);
  if(state==='playing'){elapsed+=dt;updateHospitalEvents(dt);if(!finaleActive)handleInput(dt);world.timestep=dt;world.step();if(!finaleActive)updateEnemy(dt);updateApparition(dt);updateSignalStationMotion();flicker(dt);updateDoor(dt);if(audioReady&&audioContext?.state==='suspended')audioContext.resume().catch(()=>{});}
  if(composer)composer.render(dt);else if(renderer&&scene&&camera)renderer.render(scene,camera);
}
animate();
