export const TEST_EMBEDDER_MODEL: string;
export const TEST_EMBEDDING_DIMENSIONS: number;
export function testEmbedding(text: string): Array<number>;
export function testEmbeddings(texts: Array<string>): Array<Array<number>>;
