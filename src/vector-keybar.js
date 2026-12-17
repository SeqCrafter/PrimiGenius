'use strict';
// The released source snapshot referenced this module but did not include it.
const clamp = n => Math.min(1, Math.max(0,n));
const byte = n => Math.round(clamp(n/255)*255);
let canvas;
function parseColorToRgb(color) {
    if (typeof color !== 'string' || !color.trim() || /^(none|transparent|currentcolor|inherit|url\()/i.test(color.trim())) return null;
    const hex = /^#([a-f\d]{3}|[a-f\d]{6})$/i.exec(color);
    if (hex) return (hex[1].length===3 ? [...hex[1]].map(x=>x+x) : hex[1].match(/../g)).map(x=>parseInt(x,16));
    if (typeof document === 'undefined' || !globalThis.CSS?.supports('color',color)) return null;
    canvas ??= document.createElement('canvas').getContext('2d', {willReadFrequently:true});
    if (!canvas) return null;
    canvas.clearRect(0,0,1,1); canvas.fillStyle=color; canvas.fillRect(0,0,1,1);
    const data=canvas.getImageData(0,0,1,1).data;
    return data[3] ? [...data.slice(0,3)] : null;
}
const rgbToHex = rgb => '#' + rgb.map(x=>byte(x).toString(16).padStart(2,'0')).join('');
const linear = n => n <= .04045 ? n/12.92 : ((n+.055)/1.055)**2.4;
const gamma = n => n <= .0031308 ? 12.92*n : 1.055*n**(1/2.4)-.055;
const f = n => n > (6/29)**3 ? Math.cbrt(n) : n/(3*(6/29)**2) + 4/29;
const inv = n => n > 6/29 ? n**3 : 3*(6/29)**2*(n-4/29);
function srgbToLab(rgb) {
    const [r,g,b]=rgb.map(x=>linear(clamp(x/255)));
    const x=f((.4124564*r+.3575761*g+.1804375*b)/.95047),y=f(.2126729*r+.7151522*g+.072175*b),z=f((.0193339*r+.119192*g+.9503041*b)/1.08883);
    return [116*y-16,500*(x-y),200*(y-z)];
}
function labToSrgb([l,a,b]) {
    const y=(l+16)/116,x=.95047*inv(y+a/500),z=1.08883*inv(y-b/200),v=inv(y);
    return [3.2404542*x-1.5371385*v-.4985314*z,-.969266*x+1.8760108*v+.041556*z,.0556434*x-.2040259*v+1.0572252*z].map(n=>byte(gamma(n)*255));
}
const labDistance = (a,b) => Math.hypot(...a.map((x,i)=>x-b[i]));
function compilePalette(stops,space='lab') {
    const points=stops.filter(s=>s && Number.isFinite(Number(s.offset))).map(s=>({offset:clamp(+s.offset),rgb:parseColorToRgb(s.color)}))
        .filter(s=>s.rgb).sort((a,b)=>a.offset-b.offset).map(s=>({...s,lab:srgbToLab(s.rgb)}));
    return {points,space};
}
function samplePalette({points,space},offset) {
    if (!points.length) return [0,0,0];
    const t=clamp(+offset||0);
    const i=points.findIndex(p=>p.offset>=t);
    if (i<=0) return (i===0 ? points[0] : points.at(-1)).rgb.slice();
    const a=points[i-1],b=points[i];
    if (b.offset===t) return b.rgb.slice();
    const u=(t-a.offset)/(b.offset-a.offset), key=space==='lab'?'lab':'rgb';
    const out=a[key].map((x,j)=>x+(b[key][j]-x)*u);
    return key==='lab' ? labToSrgb(out) : out;
}
function sampleGradientStops(stops,count,space) {
    const compiled=compilePalette(stops,space);
    return Array.from({length:Math.max(2,count)},(_,i)=>i).map(i=>{
        const offset=i/(Math.max(2,count)-1); return {offset,color:rgbToHex(samplePalette(compiled,offset))};
    });
}
function buildPaletteMatcher(stops) {
    const points=sampleGradientStops(stops,257,'lab').map(s=>({offset:s.offset,lab:srgbToLab(parseColorToRgb(s.color))}));
    return {matchColor(rgb) {
        if (!rgb) return null;
        const lab=srgbToLab(rgb); let best=null;
        for (const point of points) {
            const deltaE=labDistance(lab,point.lab);
            if (!best || deltaE<best.deltaE) best={offset:point.offset,deltaE};
        }
        return best;
    }};
}
function analyzePalette(stops) {
    const palette=compilePalette(stops),p=palette.points;
    const startColor=rgbToHex(samplePalette(palette,0)),endColor=rgbToHex(samplePalette(palette,1));
    const middleOffset=p.length===3 ? p[1].offset : .5;
    const white=c=>labDistance(srgbToLab(parseColorToRgb(c)),[100,0,0])<9;
    const mono=p.length===2 && white(startColor)!==white(endColor);
    return {startColor,endColor,middleOffset,middleColor:rgbToHex(samplePalette(palette,middleOffset)),
        monoColorAtStart:white(endColor),mode:mono?'mono':p.length<=2?'2color':p.length===3?'3color':'multi'};
}
const preset = (id,zh,en,mode,colors)=>({id,zh,en,mode,stops:colors.map((color,i)=>({color,offset:i/(colors.length-1)}))});
const SCIENTIFIC_PRESETS = [
    preset('viridis','蓝绿黄','Viridis','multi',['#440154','#3b528b','#21918c','#5ec962','#fde725']),
    preset('plasma','紫红黄','Plasma','multi',['#0d0887','#7e03a8','#cc4778','#f89540','#f0f921']),
    preset('blue-red','蓝白红','Blue–white–red','3color',['#2166ac','#f7f7f7','#b2182b']),
    preset('blues','蓝色渐变','Blues','mono',['#ffffff','#08519c']),
];
module.exports={parseColorToRgb,rgbToHex,srgbToLab,labDistance,compilePalette,samplePalette,sampleGradientStops,buildPaletteMatcher,analyzePalette,SCIENTIFIC_PRESETS};
