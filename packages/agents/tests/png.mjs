// Synthetic PNG files for the tests of the banner image checks (src/bannerPhoto.ts). alpha(x, y) gives each pixel's
// alpha (0-255); colorType 6 (RGBA), 4 (grey + alpha), 2 (RGB, no alpha) or 3 (palette; index 0 transparent, 1 opaque
// through tRNS). Every scanline uses filter `filter` (0-4) so the decoder's unfiltering is exercised.
import {deflateSync} from 'node:zlib';

const CRC=new Int32Array(256).map((_,n)=>{let c=n;for(let k=0;k<8;k++)c=c&1?0xedb88320^(c>>>1):c>>>1;return c});
const crc=bytes=>{let c=-1;for(const b of bytes)c=CRC[(c^b)&0xff]^(c>>>8);return (c^-1)>>>0};
function chunk(type,data){
 const out=Buffer.alloc(12+data.length);out.writeUInt32BE(data.length,0);out.write(type,4,'latin1');Buffer.from(data).copy(out,8);
 out.writeUInt32BE(crc(out.subarray(4,8+data.length)),8+data.length);return out;
}
const paeth=(a,b,c)=>{const p=a+b-c,pa=Math.abs(p-a),pb=Math.abs(p-b),pc=Math.abs(p-c);return pa<=pb&&pa<=pc?a:pb<=pc?b:c};

export function makePng({width,height,alpha=()=>255,colorType=6,depth=8,filter=0,interlace=0}){
 const channels={6:4,4:2,2:3,3:1}[colorType],bytes=depth>>3||1;
 const stride=Math.ceil(width*channels*depth/8),bpp=Math.max(1,(channels*depth)>>3);
 const raw=Buffer.alloc(height*(stride+1));let prev=Buffer.alloc(stride);
 for(let y=0;y<height;y++){
  const line=Buffer.alloc(stride);
  for(let x=0;x<width;x++){
   const a=alpha(x,y);
   if(colorType===3){const bit=x*depth;line[bit>>3]|=((a>=128?1:0)<<(8-depth-(bit&7)));continue}
   for(let c=0;c<channels;c++){
    const isAlpha=(colorType===6||colorType===4)&&c===channels-1;
    const v=isAlpha?a:120+c*30;
    for(let k=0;k<bytes;k++)line[(x*channels+c)*bytes+k]=k===0?v:0;
   }
  }
  raw[y*(stride+1)]=filter;
  for(let i=0;i<stride;i++){
   const a=i>=bpp?line[i-bpp]:0,b=prev[i],c=i>=bpp?prev[i-bpp]:0;
   const p=filter===0?0:filter===1?a:filter===2?b:filter===3?(a+b)>>1:paeth(a,b,c);
   raw[y*(stride+1)+1+i]=(line[i]-p)&0xff;
  }
  prev=line;
 }
 const ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(width,0);ihdr.writeUInt32BE(height,4);ihdr[8]=depth;ihdr[9]=colorType;ihdr[12]=interlace;
 const parts=[Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]),chunk('IHDR',ihdr)];
 if(colorType===3){parts.push(chunk('PLTE',Buffer.from([200,30,30,30,200,30])));parts.push(chunk('tRNS',Buffer.from([0,255])))}
 const z=deflateSync(raw),half=Math.ceil(z.length/2);
 parts.push(chunk('IDAT',z.subarray(0,half)),chunk('IDAT',z.subarray(half)),chunk('IEND',Buffer.alloc(0)));
 return new Uint8Array(Buffer.concat(parts));
}

// The food group in the lower right two thirds (opaque) without the top-left quarter, everything else transparent: what
// the prompt asks for. Opaque share 15/36 of the image.
export const groupAlpha=(width,height)=>(x,y)=>x>=width/3&&y>=height/3&&(x>=width/2||y>=height/2)?255:0;
