import * as T from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import modelData from './models.json';
import roomData from './rooms.json';

const templates = new Map();
const loader = new GLTFLoader();
const roomNames = Object.fromEntries(roomData.map(r => [r.id, r.name]));
const palette = { cream: '#eee4d1', wood: '#bb8c60', sage: '#93b3a3', pink: '#d99c9a', ink: '#384d4a' };
function material(color, extra = {}) { return new T.MeshStandardMaterial({ color, roughness: .82, ...extra }); }
function cube(group, x,y,z,w,h,d,color) {
  const m = new T.Mesh(new T.BoxGeometry(w,h,d), material(color));
  m.position.set(x+w/2,y+h/2,z+d/2);m.userData.ownedGeometry=true; m.castShadow = m.receiveShadow = true; group.add(m); return m;
}
function model(name) {
  if (!templates.has(name)) {
    const bytes = Uint8Array.from(atob(modelData[name]), c=>c.charCodeAt(0));
    templates.set(name, loader.parseAsync(bytes.buffer, '').then(g=>g.scene));
  }
  return templates.get(name);
}
function floorTexture(tile) {
  const c=document.createElement('canvas');c.width=c.height=512;const x=c.getContext('2d');
  x.fillStyle=tile?'#eee8db':'#c4a07b';x.fillRect(0,0,512,512);
  let seed=27; const random=()=>{seed=(seed*1664525+1013904223)>>>0;return seed/4294967296};
  if(tile){for(let a=0;a<512;a+=128)for(let b=0;b<512;b+=128){x.fillStyle=(a+b)%256===0?'#ede8dd':'#dce2d6';x.fillRect(a+2,b+2,124,124)}}
  else for(let row=0;row<8;row++){x.fillStyle=`hsl(31 30% ${61+random()*9}%)`;x.fillRect(0,row*64,512,63);x.strokeStyle='#a88968';x.lineWidth=1;for(let col=-1;col<3;col++){let a=col*256+(row%2)*128;x.strokeRect(a,row*64,256,64);for(let j=0;j<12;j++){x.globalAlpha=.13;x.beginPath();x.moveTo(a+random()*50,row*64+j*5);x.lineTo(a+240,row*64+j*5+random()*3);x.stroke();x.globalAlpha=1}}}
  const tex=new T.CanvasTexture(c);tex.colorSpace=T.SRGBColorSpace;tex.wrapS=tex.wrapT=T.RepeatWrapping;tex.repeat.set(2,2);return tex;
}
const layout = {
 hall:[['cabinetBedDrawer',.12,.2,1.05,.9,.4],['benchCushion',.16,1.55,.8,.5,.42],['coatRackStanding',1.45,.6,.4,1.65,.4],['pottedPlant',1.45,3.35,.36,.65,.36],['lampRoundFloor',.15,3.3,.3,1.5,.3]],
 bedroom:[['bedDouble',.55,.3,2.1,.88,2.25],['cabinetBedDrawer',2.95,.35,.55,.55,.5],['lampRoundTable',3.02,.41,.35,.45,.35,0,.55],['bookcaseOpen',4.5,.18,.75,1.75,.42],['pottedPlant',4.65,3.2,.48,1.1,.48],['bear',2.1,.5,.35,.4,.3,0,.65]],
 study:[['desk',.7,.3,2.3,.78,.8],['computerScreen',1.35,.47,.8,.65,.25,0,.78],['computerKeyboard',1.4,.92,.6,.04,.17,0,.79],['chairDesk',1.55,1.35,.65,1.1,.65],['bookcaseOpen',3.13,.2,.72,1.8,.42],['pottedPlant',.25,3.2,.5,.85,.5],['lampRoundFloor',3.35,3.25,.3,1.5,.3]],
 living:[['loungeSofaLong',.65,.3,2.75,.95,1.0],['tableCoffee',1.25,2.0,1.65,.42,.85],['cabinetTelevision',4.6,1.85,.48,.48,1.6,Math.PI/2],['televisionModern',4.64,2.0,.18,.88,1.25,Math.PI/2,.48],['bookcaseOpen',4.45,.15,.75,1.8,.4],['pottedPlant',.35,3.8,.65,1.15,.65],['lampRoundFloor',.18,.45,.35,1.65,.35],['books',1.45,2.16,.38,.14,.3,0,.43],['plantSmall2',2.35,2.2,.25,.36,.25,0,.44]],
 kitchen:[['kitchenCabinet',.1,.1,1.1,.9,.65],['kitchenSink',1.2,.1,1.1,.9,.65],['kitchenStove',2.3,.1,.85,.9,.65],['kitchenCabinetUpper',.2,.1,1.8,.6,.4,0,1.55],['kitchenFridge',3.2,.15,.65,1.9,.65],['table',.7,1.5,1.45,.75,.8],['stoolBar',.6,2.4,.4,.6,.4],['stoolBar',1.8,2.4,.4,.6,.4],['kitchenCoffeeMachine',.35,.22,.35,.45,.3,0,.9],['plantSmall1',2.9,2.4,.28,.4,.28]],
 bath:[['bathtub',.1,.15,1.8,.58,.85],['toilet',.12,1.55,.5,.8,.65],['bathroomSink',1.25,1.4,.65,.8,.45],['washer',1.22,2.3,.65,.8,.6],['plantSmall2',.2,2.6,.3,.45,.3]],
 balcony:[['chairCushion',1.1,.55,.75,.8,.72],['tableRound',2.15,.6,.65,.55,.65],['pottedPlant',.2,.15,.5,.9,.5],['pottedPlant',3.25,1.1,.5,1.1,.5],['plantSmall1',.3,1.3,.4,.55,.4],['plantSmall2',2.3,.76,.22,.35,.22,0,.56]]
};
const rugs={hall:[.45,1.25,1.1,2.2],bedroom:[.35,2.3,3.1,1.35],study:[.75,1.5,2.2,1.8],living:[.7,1.55,3.25,2.65],bath:[.6,1.1,.7,.4]};

export class HomeScene {
 constructor(host,onUpdate,onPick){
  this.host=host;this.onUpdate=onUpdate;this.onPick=onPick;this.angle=.68;this.zoom=1;this.night=false;this.models=0;this.token=0;this.interact=[];this.active=true;
  this.renderer=new T.WebGLRenderer({antialias:true,alpha:true,powerPreference:'low-power'});
  this.renderer.setPixelRatio(Math.min(devicePixelRatio,1.5));this.renderer.shadowMap.enabled=true;this.renderer.shadowMap.type=T.PCFSoftShadowMap;this.renderer.outputColorSpace=T.SRGBColorSpace;this.renderer.toneMapping=T.ACESFilmicToneMapping;this.renderer.toneMappingExposure=1.25;host.appendChild(this.renderer.domElement);
  this.scene=new T.Scene();this.camera=new T.OrthographicCamera(-5,5,5,-5,.1,100);
  this.ambient=new T.HemisphereLight('#fff8e9','#9caea1',2.6);this.scene.add(this.ambient);
  this.sun=new T.DirectionalLight('#ffdfaa',3.4);this.sun.position.set(-3,8,5);this.sun.castShadow=true;this.sun.shadow.mapSize.set(1024,1024);Object.assign(this.sun.shadow.camera,{left:-10,right:10,top:10,bottom:-10});this.sun.shadow.bias=-.001;this.sun.shadow.normalBias=.035;this.scene.add(this.sun);
  this.fill=new T.DirectionalLight('#d9edff',1.2);this.fill.position.set(5,4,-3);this.scene.add(this.fill);
  this.ray=new T.Raycaster();this.pointer=new T.Vector2();this.resize=new ResizeObserver(()=>this.frame());this.resize.observe(host);
  this.lastFrame=0;this.loop=(time)=>{this.raf=requestAnimationFrame(this.loop);if(time-this.lastFrame<42||document.hidden||!this.active||!this.host.getBoundingClientRect().width)return;this.lastFrame=time;this.renderer.render(this.scene,this.camera);this.onUpdate?.()};this.raf=requestAnimationFrame(this.loop);
  this.click=e=>{if(e.target!==this.renderer.domElement)return;const rect=host.getBoundingClientRect();this.pointer.set((e.clientX-rect.left)/rect.width*2-1,-(e.clientY-rect.top)/rect.height*2+1);this.ray.setFromCamera(this.pointer,this.camera);const hit=this.ray.intersectObjects(this.interact,true)[0];if(hit){let o=hit.object;while(o&&!o.userData.zone)o=o.parent;if(o)this.onPick?.(o.userData.zone)}};host.addEventListener('click',this.click);
  this.renderer.domElement.addEventListener('webglcontextlost',e=>{e.preventDefault();host.dispatchEvent(new Event('renderlost'))});
 }
 async setRoom(id){
  const token=++this.token;this.room=roomData.find(r=>r.id===id)||roomData[0];this.plan=false;this.models=0;this.interact=[];
  if(this.group){this.scene.remove(this.group);this.disposeGroup(this.group)}
  const g=new T.Group();this.group=g;this.scene.add(g);const r=this.room;
  const floor=new T.Mesh(new T.BoxGeometry(r.w,.18,r.d),material('#ffffff',{map:floorTexture(r.floor==='tile')}));floor.userData.ownedGeometry=true;floor.position.set(r.w/2,-.1,r.d/2);floor.receiveShadow=true;g.add(floor);
  cube(g,-.1,-.28,-.1,r.w+.2,.18,r.d+.2,'#e8d9c0');
  const wall=r.id==='bedroom'?'#d9dbcb':r.id==='bath'?'#d4e2df':'#ebe6d8';
  if(id!=='balcony'){
   cube(g,-.12,0,-.12,r.w+.12,1.85,.12,wall);cube(g,-.12,0,0,.12,1.85,r.d, '#d6ddd0');
   cube(g,-.15,1.85,-.15,r.w+.3,.07,.18,'#b8bca7');cube(g,-.15,1.85,0,.18,.07,r.d,'#b8bca7');
   cube(g,0,.03,.012,r.w,.09,.045,'#f6f0e3');cube(g,.01,.03,0,.045,.09,r.d,'#f6f0e3');
   const wx=r.w>.1?Math.min(r.w-1.3,.4):.2;cube(g,wx,.85,.006,1.12,.83,.05,'#ad8c69');cube(g,wx+.06,.91,.06,1,.7,.025,this.night?'#3b5364':'#b0d7cf');cube(g,wx+.54,.91,.09,.035,.7,.025,'#fff4de');cube(g,wx,.81,.01,1.2,.07,.2,'#b29170');
   // Framed original vector artwork, replacing the former room textures.
   if(r.w>3){cube(g,r.w-1.2,1.05,.02,.62,.55,.06,'#9d7959');cube(g,r.w-1.16,1.09,.085,.54,.47,.015,'#efdfbd');const art=new T.Mesh(new T.CircleGeometry(.17,32),material('#bb7862'));art.userData.ownedGeometry=true;art.position.set(r.w-.87,1.34,.11);g.add(art)}
  } else {
   for(let x=0;x<=r.w;x+=.5)cube(g,x,0,r.d-.05,.035,.85,.035,'#a7b6a8');cube(g,0,.85,r.d-.06,r.w,.035,.05,'#839f91');
   for(let z=0;z<r.d;z+=.5)cube(g,.02,0,z,.035,.85,.035,'#a7b6a8');cube(g,0,.85,0,.05,.035,r.d,'#839f91');
   for(let x=.2;x<r.w;x+=.45){const bulb=new T.Mesh(new T.SphereGeometry(.035,8,8),material('#ffe2a3',{emissive:'#ffc566',emissiveIntensity:1}));bulb.userData.ownedGeometry=true;bulb.position.set(x,1.8,.04);g.add(bulb)}
  }
  if(rugs[id]){const [x,z,w,d]=rugs[id];cube(g,x,.008,z,w,.018,d,id==='bedroom'?'#d6aaa4':id==='living'?'#d8c9aa':'#9cb7a9')}
  // A real soft shadow on the ground, without expensive post-processing.
  const ground=new T.Mesh(new T.PlaneGeometry(80,80),new T.ShadowMaterial({opacity:.14}));ground.userData.ownedGeometry=true;ground.rotation.x=-Math.PI/2;ground.position.y=-.3;ground.receiveShadow=true;g.add(ground);
  this.frame();
  await Promise.all(layout[id].map(async ([name,x,z,w,h,d,rot=0,y=0],index)=>{
   const template=await model(name);if(token!==this.token)return;
   const object=new T.Group();const instance=template.clone(true);instance.rotation.y=rot;object.add(instance);
   const bounds=new T.Box3().setFromObject(object);const size=bounds.getSize(new T.Vector3());object.scale.set(w/size.x,h/size.y,d/size.z);object.updateMatrixWorld(true);
   const b=new T.Box3().setFromObject(object);object.position.add(new T.Vector3(x-b.min.x,y-b.min.y,z-b.min.z));
   object.traverse(m=>{if(!m.isMesh)return;m.castShadow=true;m.receiveShadow=true;if(Array.isArray(m.material))m.material=m.material.map(a=>this.rematerial(a));else m.material=this.rematerial(m.material)});
   const zones=r.zones||[];let zone=zones.find(a=>x+w/2>=a.x-.3&&x+w/2<=a.x+a.w+.3&&z+d/2>=a.y-.3&&z+d/2<=a.y+a.d+.3);
   if(!zone)zone={label:name,sub:'看看',mode:'idle'};
   object.userData.zone={...zone,key:id+':'+zone.label};g.add(object);this.interact.push(object);this.models++;
  }));return this;
 }
 rematerial(old){
  const color=old.color.clone();const hsl={};color.getHSL(hsl);
  if(hsl.h<.09&&hsl.s>.48&&hsl.l>.3)color.set('#8eafa4');
  return new T.MeshStandardMaterial({color,roughness:.78,metalness:0,transparent:old.transparent,opacity:old.opacity});
 }
 frame(){
  const width=this.host.clientWidth,height=this.host.clientHeight;if(!width||!height)return;this.renderer.setSize(width,height,false);
  const r=this.room||{w:5.6,d:5};const aspect=width/height;
  const cx=r.w/2,cz=r.d/2;this.camera.position.set(cx+Math.sin(this.angle)*12,10.5,cz+Math.cos(this.angle)*12);this.camera.lookAt(cx,.55,cz);this.camera.updateMatrixWorld();
  // Fit all eight corners of the actual room, including the walls, at every aspect ratio.
  const points=[];for(const x of [0,r.w])for(const y of [-.3,2.1])for(const z of [0,r.d])points.push(new T.Vector3(x,y,z).applyMatrix4(this.camera.matrixWorldInverse));
  const minX=Math.min(...points.map(p=>p.x)),maxX=Math.max(...points.map(p=>p.x)),minY=Math.min(...points.map(p=>p.y)),maxY=Math.max(...points.map(p=>p.y));
  const vertical=Math.max((maxX-minX+.8)/aspect,maxY-minY+.8);const centerX=(minX+maxX)/2,centerY=(minY+maxY)/2;
  this.camera.left=centerX-vertical*aspect/2;this.camera.right=centerX+vertical*aspect/2;this.camera.top=centerY+vertical/2;this.camera.bottom=centerY-vertical/2;this.camera.zoom=this.zoom;this.camera.updateProjectionMatrix();this.onUpdate?.();
 }
 project(x,y,z){const p=new T.Vector3(x,y,z).project(this.camera);return{x:(p.x*.5+.5)*this.host.clientWidth,y:(-.5*p.y+.5)*this.host.clientHeight,unit:this.host.clientHeight/(this.camera.top-this.camera.bottom)*this.camera.zoom}}
 unproject(clientX,clientY){const b=this.host.getBoundingClientRect();this.pointer.set((clientX-b.left)/b.width*2-1,-(clientY-b.top)/b.height*2+1);this.ray.setFromCamera(this.pointer,this.camera);const hit=new T.Vector3();this.ray.ray.intersectPlane(new T.Plane(new T.Vector3(0,1,0),0),hit);return{x:T.MathUtils.clamp(hit.x,.3,this.room.w-.3),z:T.MathUtils.clamp(hit.z,.4,this.room.d-.25)}}
 rotate(delta){this.angle=T.MathUtils.clamp(this.angle+delta,.22,1.24);this.frame()}
 setZoom(delta){this.zoom=T.MathUtils.clamp(this.zoom+delta,.75,1.45);this.frame()}
 setNight(n){this.night=n;this.ambient.intensity=n?1.3:2.6;this.sun.intensity=n?1.1:3.4;this.sun.color.set(n?'#b6ceff':'#ffdfaa');this.fill.intensity=n?.55:1.2;this.renderer.toneMappingExposure=n?1:1.25}
 disposeGroup(g){g.traverse(o=>{if(o.isMesh){/* Imported GLB geometry is shared across room visits. */if(o.userData.ownedGeometry)o.geometry.dispose();if(o.material?.map?.isCanvasTexture)o.material.map.dispose();if(Array.isArray(o.material))o.material.forEach(m=>m.dispose());else o.material?.dispose()}})}
 destroy(){this.active=false;this.token++;if(this.group)this.disposeGroup(this.group);cancelAnimationFrame(this.raf);this.resize.disconnect();this.host.removeEventListener('click',this.click);this.renderer.dispose();this.renderer.domElement.remove()}
}
window.HOUSE={rooms:roomData,total:100,byId:id=>roomData.find(r=>r.id===id),modeRoom:{sleep:'bedroom',work:'study',eat:'kitchen',sofa:'living',bath:'bath',balcony:'balcony'}};
window.FeiyuHome={HomeScene,roomNames};
