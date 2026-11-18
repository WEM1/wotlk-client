// The part of @wowserhq/stormjs (StormLib compiled with Emscripten, MIT) this project uses.
declare module "@wowserhq/stormjs" {
  export interface StormFile {
    read(): Uint8Array;
    close(): void;
  }
  export interface StormSearchResult {
    fileName: string;
  }
  export interface StormArchive {
    hasFile(fileName: string): boolean;
    openFile(fileName: string): StormFile;
    search(mask: string, listfile?: string): StormSearchResult[];
    close(): void;
  }
  export const MPQ: {
    open(path: string, mode: "r"): Promise<StormArchive>;
  };
  export const FS: {
    mkdir(path: string): void;
    mount(type: unknown, options: { root: string }, mountpoint: string): void;
    filesystems: { NODEFS: unknown };
  };
}
