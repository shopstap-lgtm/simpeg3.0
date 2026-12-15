export interface KecamatanInfo {
  slug: string;
  nama: string;
  dbName: string;
  adminUsername: string;
}

export const KECAMATAN_LIST: KecamatanInfo[] = [
  { slug: 'babelan', nama: 'Babelan', dbName: 'simpeg_babelan', adminUsername: 'admin_babelan' },
  { slug: 'bojongmangu', nama: 'Bojongmangu', dbName: 'simpeg_bojongmangu', adminUsername: 'admin_bojongmangu' },
  { slug: 'cabangbungin', nama: 'Cabangbungin', dbName: 'simpeg_cabangbungin', adminUsername: 'admin_cabangbungin' },
  { slug: 'cibarusah', nama: 'Cibarusah', dbName: 'simpeg_cibarusah', adminUsername: 'admin_cibarusah' },
  { slug: 'cibitung', nama: 'Cibitung', dbName: 'simpeg_cibitung', adminUsername: 'admin_cibitung' },
  { slug: 'cikarang-barat', nama: 'Cikarang Barat', dbName: 'simpeg_cikarang_barat', adminUsername: 'admin_cikbar' },
  { slug: 'cikarang-pusat', nama: 'Cikarang Pusat', dbName: 'simpeg_cikarang_pusat', adminUsername: 'admin_cikpus' },
  { slug: 'cikarang-selatan', nama: 'Cikarang Selatan', dbName: 'simpeg_cikarang_selatan', adminUsername: 'admin_ciksel' },
  { slug: 'cikarang-timur', nama: 'Cikarang Timur', dbName: 'simpeg_cikarang_timur', adminUsername: 'admin_ciktim' },
  { slug: 'cikarang-utara', nama: 'Cikarang Utara', dbName: 'simpeg_cikarang_utara', adminUsername: 'admin_cikut' },
  { slug: 'karangbahagia', nama: 'Karangbahagia', dbName: 'simpeg_karangbahagia', adminUsername: 'admin_karbag' },
  { slug: 'kedungwaringin', nama: 'Kedungwaringin', dbName: 'simpeg_kedungwaringin', adminUsername: 'admin_kedung' },
  { slug: 'muaragembong', nama: 'Muara Gembong', dbName: 'simpeg_muaragembong', adminUsername: 'admin_mugem' },
  { slug: 'pebayuran', nama: 'Pebayuran', dbName: 'simpeg_pebayuran', adminUsername: 'admin_pebayuran' },
  { slug: 'serang-baru', nama: 'Serang Baru', dbName: 'simpeg_serang_baru', adminUsername: 'admin_serba' },
  { slug: 'setu', nama: 'Setu', dbName: 'simpeg_setu', adminUsername: 'admin_setu' },
  { slug: 'sukakarya', nama: 'Sukakarya', dbName: 'simpeg_sukakarya', adminUsername: 'admin_sukakarya' },
  { slug: 'sukatani', nama: 'Sukatani', dbName: 'simpeg_sukatani', adminUsername: 'admin_sukatani' },
  { slug: 'sukawangi', nama: 'Sukawangi', dbName: 'simpeg_sukawangi', adminUsername: 'admin_sukawangi' },
  { slug: 'tambelang', nama: 'Tambelang', dbName: 'simpeg_tambelang', adminUsername: 'admin_tambelang' },
  { slug: 'tambun-selatan', nama: 'Tambun Selatan', dbName: 'simpeg_tambun_selatan', adminUsername: 'admin_tamsel' },
  { slug: 'tambun-utara', nama: 'Tambun Utara', dbName: 'simpeg_tambun_utara', adminUsername: 'admin_tamara' },
  { slug: 'tarumajaya', nama: 'Tarumajaya', dbName: 'simpeg_tarumajaya', adminUsername: 'admin_tarumajaya' },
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
