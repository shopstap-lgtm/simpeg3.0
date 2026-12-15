export interface KecamatanInfo {
  slug: string;
  nama: string;
  dbName: string;
}

export const KECAMATAN_LIST: KecamatanInfo[] = [
  { slug: 'babelan', nama: 'Babelan', dbName: 'simpeg_babelan' },
  { slug: 'bojongmangu', nama: 'Bojongmangu', dbName: 'simpeg_bojongmangu' },
  { slug: 'cabangbungin', nama: 'Cabangbungin', dbName: 'simpeg_cabangbungin' },
  { slug: 'cibarusah', nama: 'Cibarusah', dbName: 'simpeg_cibarusah' },
  { slug: 'cibitung', nama: 'Cibitung', dbName: 'simpeg_cibitung' },
  { slug: 'cikarang-barat', nama: 'Cikarang Barat', dbName: 'simpeg_cikarang_barat' },
  { slug: 'cikarang-pusat', nama: 'Cikarang Pusat', dbName: 'simpeg_cikarang_pusat' },
  { slug: 'cikarang-selatan', nama: 'Cikarang Selatan', dbName: 'simpeg_cikarang_selatan' },
  { slug: 'cikarang-timur', nama: 'Cikarang Timur', dbName: 'simpeg_cikarang_timur' },
  { slug: 'cikarang-utara', nama: 'Cikarang Utara', dbName: 'simpeg_cikarang_utara' },
  { slug: 'karangbahagia', nama: 'Karangbahagia', dbName: 'simpeg_karangbahagia' },
  { slug: 'kedungwaringin', nama: 'Kedungwaringin', dbName: 'simpeg_kedungwaringin' },
  { slug: 'muaragembong', nama: 'Muara Gembong', dbName: 'simpeg_muaragembong' },
  { slug: 'pebayuran', nama: 'Pebayuran', dbName: 'simpeg_pebayuran' },
  { slug: 'serang-baru', nama: 'Serang Baru', dbName: 'simpeg_serang_baru' },
  { slug: 'setu', nama: 'Setu', dbName: 'simpeg_setu' },
  { slug: 'sukakarya', nama: 'Sukakarya', dbName: 'simpeg_sukakarya' },
  { slug: 'sukatani', nama: 'Sukatani', dbName: 'simpeg_sukatani' },
  { slug: 'sukawangi', nama: 'Sukawangi', dbName: 'simpeg_sukawangi' },
  { slug: 'tambelang', nama: 'Tambelang', dbName: 'simpeg_tambelang' },
  { slug: 'tambun-selatan', nama: 'Tambun Selatan', dbName: 'simpeg_tambun_selatan' },
  { slug: 'tambun-utara', nama: 'Tambun Utara', dbName: 'simpeg_tambun_utara' },
  { slug: 'tarumajaya', nama: 'Tarumajaya', dbName: 'simpeg_tarumajaya' },
];

const KECAMATAN_MAP = new Map<string, KecamatanInfo>(
  KECAMATAN_LIST.map((k) => [k.slug, k])
);

export function getKecamatanBySlug(slug?: string | null): KecamatanInfo | null {
  if (!slug) return null;
  return KECAMATAN_MAP.get(slug.toLowerCase().trim()) || null;
}

export function isValidKecamatanSlug(slug?: string | null): boolean {
  return Boolean(getKecamatanBySlug(slug));
}
