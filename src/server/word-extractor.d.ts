declare module 'word-extractor' {
  interface ExtractedDocument {
    getBody(): string;
    getHeaders(opts?: { includeFooters?: boolean }): string;
    getFooters(): string;
    getFootnotes(): string;
    getEndnotes(): string;
  }

  export default class WordExtractor {
    extract(filePathOrBuffer: string | Buffer): Promise<ExtractedDocument>;
  }
}
