import { screen, type Camera, type Shape, type Size } from "./geometry";
import { capacity } from "./scene";

const light = [
  "#ffffff",
  "#ddf6e9",
  "#deeffe",
  "#ede7ff",
  "#fff0c8",
  "#ffe4e7",
];
const night = [
  "#262e30",
  "#163e34",
  "#203949",
  "#36304f",
  "#44381f",
  "#482c37",
];
export const palette = (dark: boolean) => (dark ? night : light);
function rgb(values: string[]) {
  return new Float32Array(
    values.flatMap((hex) =>
      [1, 3, 5].map((index) => parseInt(hex.slice(index, index + 2), 16) / 255),
    ),
  );
}
const swatches = [rgb(light), rgb(night)];
const vertex = `#version 300 es
layout(location=0) in vec4 box;
layout(location=1) in float tint;
flat out float swatch;
uniform vec2 viewport;
out vec2 local;
flat out vec2 size;
void main(){
 vec2 corner=vec2(gl_VertexID & 1,(gl_VertexID >> 1) & 1);
 swatch=tint;
 size=box.zw;
 local=corner*size;
 vec2 screen=(box.xy+local)/viewport;
 gl_Position=vec4(screen*vec2(2,-2)+vec2(-1,1),0,1);
}`;
const fragment = `#version 300 es
precision highp float;
in vec2 local;
flat in vec2 size;
flat in float swatch;
uniform vec3 colors[6];
uniform bool dark;
out vec4 color;
void main(){
 vec3 edge=dark?vec3(.39,.75,.64):vec3(.17,.53,.45);
 vec3 face=dark?vec3(.15,.26,.24):vec3(.87,.95,.92);
 vec2 pad=min(local,size-local);
 if(swatch>=0.){
   vec3 fill=colors[int(swatch)];
   float radius=min(8.,min(size.x,size.y)*.25);
   float d=length(max(vec2(radius)-pad,0.));
   if(d>radius) discard;
   vec3 line=dark?vec3(.33,.38,.39):vec3(.75,.80,.79);
   color=vec4(d>radius-1.?line:fill,1.);
   return;
 }
 bool detail=min(size.x,size.y)>=14.;
 if(detail){
   float d=length(max(vec2(4.)-pad,0.));
   if(d>4.) discard;
   color=vec4(d>3.||local.x<3.?edge:face,1.);
 }else color=vec4(edge,1.);
}`;

function batch(gl: WebGL2RenderingContext) {
  const program = gl.createProgram();
  const buffer = gl.createBuffer();
  const indices = gl.createBuffer();
  if (!program || !buffer || !indices) {
    gl.deleteBuffer(buffer);
    gl.deleteBuffer(indices);
    gl.deleteProgram(program);
    return;
  }
  function dispose() {
    gl.deleteBuffer(buffer);
    gl.deleteBuffer(indices);
    gl.deleteProgram(program);
  }
  for (const [kind, source] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = gl.createShader(kind);
    if (!shader) {
      dispose();
      return;
    }
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    dispose();
    return;
  }
  gl.useProgram(program);
  const size = gl.getUniformLocation(program, "viewport");
  const colors = gl.getUniformLocation(program, "colors[0]");
  const theme = gl.getUniformLocation(program, "dark");
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  let allocated = 0;
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 20, 0);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 1, gl.FLOAT, false, 20, 16);
  // Four vertices per box fit in 16-bit indices. Reuse the same two
  // triangles across frames and submit one draw for the whole scene.
  function reserve(bytes: number) {
    if (bytes <= allocated) return;
    allocated = bytes;
    gl.bufferData(gl.ARRAY_BUFFER, bytes, gl.DYNAMIC_DRAW);
    const slots = bytes / 80;
    const elements = new Uint16Array(slots * 6);
    for (let i = 0; i < slots; i++) {
      const k = i * 4,
        j = i * 6;
      elements[j] = k;
      elements[j + 1] = k + 1;
      elements[j + 2] = k + 2;
      elements[j + 3] = k + 2;
      elements[j + 4] = k + 1;
      elements[j + 5] = k + 3;
    }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indices);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, elements, gl.STATIC_DRAW);
  }
  return {
    dispose,
    paint(data: Float32Array, count: number, s: Size, dark: boolean) {
      gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
      gl.clear(gl.COLOR_BUFFER_BIT);
      if (!count) return;
      gl.uniform2f(size, s.width, s.height);
      gl.uniform3fv(colors, swatches[Number(dark)]!);
      gl.uniform1i(theme, Number(dark));
      reserve(data.byteLength);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, count * 20);
      gl.drawElements(gl.TRIANGLES, count * 6, gl.UNSIGNED_SHORT, 0);
    },
  };
}

export function backingSize(size: Size, ratio: number) {
  const factor = Math.min(
    ratio,
    4096 / Math.max(size.width, size.height),
    Math.sqrt(8_388_608 / (size.width * size.height)),
  );
  return {
    width: Math.max(1, Math.round(size.width * factor)),
    height: Math.max(1, Math.round(size.height * factor)),
  };
}

export function renderer(host: HTMLElement, redraw: () => void) {
  const gpu = document.createElement("canvas"),
    cpu = document.createElement("canvas");
  let boxes: Float32Array | undefined;
  let gl: WebGL2RenderingContext | null = null;
  let hardware: ReturnType<typeof batch>;
  let ctx: CanvasRenderingContext2D | null = null;
  let initialized = false;
  function useContext(restored?: Event) {
    hardware = gl && !gl.isContextLost() ? batch(gl) : undefined;
    if (!hardware) ctx = cpu.getContext("2d");
    else {
      cpu.width = cpu.height = 1;
      ctx = null;
    }
    host.dataset.renderer = hardware ? "webgl2" : "2d";
    host.replaceChildren(hardware ? gpu : cpu);
    if (restored) redraw();
  }
  function lost(e: Event) {
    e.preventDefault();
    hardware = undefined;
    ctx = cpu.getContext("2d");
    host.dataset.renderer = "2d";
    host.replaceChildren(cpu);
    redraw();
  }
  cpu.addEventListener("contextrestored", redraw);
  gpu.addEventListener("webglcontextlost", lost);
  gpu.addEventListener("webglcontextrestored", useContext);
  return {
    draw(shapes: Shape[], c: Camera, s: Size, dark: boolean) {
      // Empty boards use only the CSS grid. Don't allocate a GPU surface for them.
      // A GL context can dominate an otherwise small board. Use the existing
      // 2D path for the first few cards and promote once without oscillation.
      if (!initialized && shapes.length <= 32 && shapes.every((p) => p.style)) {
        if (!ctx) {
          if (!shapes.length) return;
          ctx = cpu.getContext("2d");
          host.dataset.renderer = "2d";
          host.replaceChildren(cpu);
        }
      } else if (!initialized) {
        initialized = true;
        try {
          gl = gpu.getContext("webgl2", {
            alpha: true,
            antialias: false,
            depth: false,
            stencil: false,
          });
        } catch {
          gl = null;
        }
        useContext();
      }
      const surface = hardware ? gpu : cpu;
      const pixels = backingSize(s, window.devicePixelRatio || 1);
      if (surface.width !== pixels.width) surface.width = pixels.width;
      if (surface.height !== pixels.height) surface.height = pixels.height;
      if (ctx) {
        ctx.setTransform(
          pixels.width / s.width,
          0,
          0,
          pixels.height / s.height,
          0,
          0,
        );
        ctx.clearRect(0, 0, s.width, s.height);
      }
      const edge = dark ? "#63bfa3" : "#2b8773";
      if (hardware && (!boxes || boxes.length < shapes.length * 20))
        boxes = new Float32Array(
          20 *
            Math.min(
              capacity,
              2 ** Math.ceil(Math.log2(Math.max(64, shapes.length))),
            ),
        );
      let count = 0;
      let edgeSet = false;
      for (const p of shapes) {
        if (p.vector || p.org?.kind || p.org?.hidden) continue;
        // Transform and clip in doubles before packing for the GPU.
        const pos = screen(c, s, p);
        const x = Math.max(-8, pos.x),
          y = Math.max(-8, pos.y);
        const w = Math.max(
          1,
          Math.min(s.width + 8, pos.x + p.width * c.zoom) - x,
        );
        const h = Math.max(
          1,
          Math.min(s.height + 8, pos.y + p.height * c.zoom) - y,
        );
        const tint = p.style || p.color ? (p.color ?? 0) : -1;
        if (ctx) {
          if (tint >= 0) {
            edgeSet = false;
            ctx.fillStyle = palette(dark)[tint]!;
            ctx.strokeStyle = dark ? "#ffffff35" : "#21302d38";
            ctx.beginPath();
            ctx.roundRect(x, y, w, h, Math.min(8, w / 4, h / 4));
            ctx.fill();
            ctx.stroke();
            continue;
          }
          if (!edgeSet) ctx.fillStyle = edge;
          edgeSet = true;
          ctx.fillRect(x, y, w, h);
          if (Math.min(w, h) >= 14) {
            edgeSet = false;
            ctx.fillStyle = dark ? "#26423d" : "#def2eb";
            ctx.fillRect(x + 3, y + 1, w - 4, h - 2);
          }
        } else if (boxes) {
          for (let i = 0; i < 4; i++) {
            boxes[count++] = x;
            boxes[count++] = y;
            boxes[count++] = w;
            boxes[count++] = h;
            boxes[count++] = tint;
          }
        }
      }
      if (boxes) hardware?.paint(boxes, count / 20, s, dark);
    },
    dispose() {
      cpu.removeEventListener("contextrestored", redraw);
      gpu.removeEventListener("webglcontextlost", lost);
      gpu.removeEventListener("webglcontextrestored", useContext);
      hardware?.dispose();
      gl?.getExtension("WEBGL_lose_context")?.loseContext();
      gpu.width = cpu.width = 1;
      host.replaceChildren();
    },
  };
}
