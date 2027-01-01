/**
 * Cloudflare Workers replacement for the small part of `sharp` this app uses.
 * Workers cannot load native add-ons, so vite.config.ts aliases "sharp" to this
 * file for the Cloudflare build only. `next build` and Vitest keep real sharp.
 *
 * Raster work goes to the Cloudflare Images binding, which also strips
 * EXIF/GPS and applies EXIF orientation. SVG masters are rasterized by resvg.
 * Anything outside the supported subset throws instead of degrading silently.
 */
import { env } from "cloudflare:workers";
import { initWasm, Resvg } from "@resvg/resvg-wasm";
import resvgWasm from "@resvg/resvg-wasm/index_bg.wasm?module";

type Rgba = { r: number; g: number; b: number; alpha: number };
type ResizeOptions = {
  width?: number;
  height?: number;
  fit?: "contain" | "inside";
  background?: Rgba;
  withoutEnlargement?: boolean;
};
type CreateInput = { create: { width: number; height: number; channels: number; background: Rgba } };
type InputOptions = { failOn?: string; limitInputPixels?: number; density?: number };
type Metadata = {
  format?: string;
  width?: number;
  height?: number;
  pages?: number;
  exif?: Uint8Array;
};
type OutputFormat = "image/png" | "image/webp";
type Overlay = { input: Uint8Array; top: number; left: number };
type Transform = Record<string, unknown>;
interface ImageHandle {
  transform(options: Transform): ImageHandle;
  draw(image: ReadableStream, options: { top: number; left: number }): ImageHandle;
  output(options: { format: OutputFormat; quality?: number }): Promise<{ response(): Response }>;
}
interface ImagesApi {
  info(stream: ReadableStream): Promise<{ format: string; width?: number; height?: number }>;
  input(stream: ReadableStream): ImageHandle;
}

const images = (): ImagesApi => {
  const binding = (env as unknown as { IMAGES?: ImagesApi }).IMAGES;
  if (!binding) throw new Error("Cloudflare Images binding is not configured.");
  return binding;
};

const streamOf = (bytes: Uint8Array): ReadableStream =>
  new Response(new Uint8Array(bytes)).body as ReadableStream;

const css = ({ r, g, b, alpha }: Rgba) => `rgba(${r},${g},${b},${alpha})`;

let wasmReady: Promise<void> | undefined;
const loadResvg = () => (wasmReady ??= initWasm(resvgWasm));

function isSvg(bytes: Uint8Array): boolean {
  const head = new TextDecoder().decode(bytes.subarray(0, 1024)).trimStart().toLowerCase();
  return head.startsWith("<") && (head.includes("<svg") || head.startsWith("<?xml"));
}

/** Walks WebP RIFF chunks, which the Images binding does not describe. */
function webpDetails(bytes: Uint8Array): { animated: boolean; exif?: Uint8Array } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let animated = false;
  let exif: Uint8Array | undefined;
  for (let at = 12; at + 8 <= bytes.length; ) {
    const id = String.fromCharCode(...bytes.subarray(at, at + 4));
    const size = view.getUint32(at + 4, true);
    if (id === "ANIM" || id === "ANMF") animated = true;
    if (id === "EXIF") exif = bytes.subarray(at + 8, at + 8 + size);
    at += 8 + size + (size % 2);
  }
  return { animated, exif };
}

class WorkersSharp {
  private size?: ResizeOptions;
  private out: { format: OutputFormat; quality?: number } = { format: "image/png" };
  private overlays: Overlay[] = [];

  constructor(
    private readonly source: Uint8Array | CreateInput,
    private readonly options: InputOptions = {}
  ) {}

  async metadata(): Promise<Metadata> {
    if (!(this.source instanceof Uint8Array)) {
      return { format: "raw", ...this.source.create };
    }
    if (isSvg(this.source)) {
      await loadResvg();
      const svg = new Resvg(this.source);
      try {
        return { format: "svg", width: Math.round(svg.width), height: Math.round(svg.height) };
      } finally {
        svg.free();
      }
    }
    const info = await images().info(streamOf(this.source));
    const width = info.width ?? 0;
    const height = info.height ?? 0;
    const limit = this.options.limitInputPixels;
    if (limit && width * height > limit) throw new Error("Input image exceeds pixel limit");
    const format = info.format.replace("image/", "");
    const webp = format === "webp" ? webpDetails(this.source) : undefined;
    return {
      format,
      width,
      height,
      ...(webp?.animated ? { pages: 2 } : {}),
      ...(webp?.exif ? { exif: webp.exif } : {}),
    };
  }

  /** Argument-free rotate() means "apply EXIF orientation"; Images always does. */
  rotate(): this {
    return this;
  }

  resize(width: number | ResizeOptions, height?: number, options: ResizeOptions = {}): this {
    this.size = typeof width === "number" ? { ...options, width, height } : width;
    return this;
  }

  composite(overlays: Overlay[]): this {
    this.overlays = overlays;
    return this;
  }

  png(): this {
    this.out = { format: "image/png" };
    return this;
  }

  webp({ quality }: { quality?: number; effort?: number } = {}): this {
    this.out = { format: "image/webp", quality };
    return this;
  }

  async toBuffer(): Promise<Buffer> {
    let bytes: Uint8Array;
    if (this.source instanceof Uint8Array) {
      bytes = isSvg(this.source) ? await this.rasterizeSvg(this.source) : this.source;
    } else {
      const { width, height, background } = this.source.create;
      bytes = await this.renderSvg(
        `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="rgb(${background.r},${background.g},${background.b})" fill-opacity="${background.alpha}"/></svg>`
      );
    }

    let image = images().input(streamOf(bytes));
    if (this.size) image = image.transform(this.transformFor(this.size));
    for (const { input, top, left } of this.overlays) {
      image = image.draw(streamOf(input), { top, left });
    }
    const response = (await image.output(this.out)).response();
    if (!response.ok) throw new Error(`Image processing failed (${response.status})`);
    return Buffer.from(await response.arrayBuffer());
  }

  private transformFor({ width, height, fit, background, withoutEnlargement }: ResizeOptions) {
    if (fit === "inside") {
      return { width, height, fit: withoutEnlargement ? "scale-down" : "contain" };
    }
    if (fit === "contain") {
      // sharp's "contain" letterboxes to the exact size; Images calls that "pad".
      return { width, height, fit: "pad", ...(background ? { background: css(background) } : {}) };
    }
    throw new Error(`Unsupported resize fit on Cloudflare: ${fit ?? "default"}`);
  }

  private async rasterizeSvg(bytes: Uint8Array): Promise<Uint8Array> {
    const { width = 1, height = 1 } = await this.metadata();
    const target = Math.max(this.size?.width ?? width, this.size?.height ?? height);
    return this.renderSvg(
      bytes,
      width >= height ? { mode: "width", value: target } : { mode: "height", value: target }
    );
  }

  private async renderSvg(
    svg: string | Uint8Array,
    fitTo?: { mode: "width"; value: number } | { mode: "height"; value: number }
  ): Promise<Uint8Array> {
    await loadResvg();
    const renderer = new Resvg(svg, fitTo ? { fitTo } : undefined);
    try {
      const rendered = renderer.render();
      try {
        return rendered.asPng();
      } finally {
        rendered.free();
      }
    } finally {
      renderer.free();
    }
  }
}

export default function sharp(
  source: Uint8Array | CreateInput,
  options?: InputOptions
): WorkersSharp {
  return new WorkersSharp(source, options);
}
