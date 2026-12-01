/* The part of pngjs (MIT) that server/upload/image.ts uses; the package ships no type declarations. */
declare module "pngjs" {
  interface Decoded { width: number; height: number; data: Buffer }
  export const PNG: {
    sync: {
      read(buffer: Buffer, options?: { checkCRC?: boolean; skipRescale?: boolean }): Decoded;
      write(png: Decoded, options?: { colorType?: number; inputColorType?: number; bitDepth?: number; inputHasAlpha?: boolean; deflateLevel?: number }): Buffer;
    };
  };
}
