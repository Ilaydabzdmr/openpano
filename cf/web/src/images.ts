import { uploadFile } from './board/api';

/** Görsel yükler (kapak, kart görseli); dosya R2'ye gider, geriye /api/files/... adresi döner. */
export const uploadImage = async (file: File, _opts?: { kind?: string }): Promise<{ url: string }> => {
  const { url } = await uploadFile(file);
  return { url };
};
