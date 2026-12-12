import {chapter,filter,isoDate,manga,normalizeText,parseError,record,string} from '../core/data.mjs';
import {finiteNumber,requireArray,requireRecord,urlWithQuery} from '../core/http.mjs';

const orders = {
  latest:{sort:'latest',path:'/manga-list/latest-manga'},
  newest:{sort:'newest',path:'/manga-list/new-manga'},
  topview:{sort:'views',path:'/manga-list/hot-manga'},
};
const genres = ['All','Action','Adult','Adventure','Comedy','Cooking','Doujinshi','Drama','Ecchi','Fantasy','Gender bender','Harem',
  'Historical','Horror','Isekai','Josei','Manhua','Manhwa','Martial arts','Mature','Mecha','Medical','Mystery','One shot','Psychological',
  'Romance','School life','Sci fi','Seinen','Shoujo','Shoujo ai','Shounen','Shounen ai','Slice of life','Smut','Sports','Supernatural','Tragedy','Webtoons','Yaoi','Yuri'];
const genreOptions = genres.map(label => [label.toLowerCase().replaceAll(' ','-'),label]);

export function buildFilters() {
  return [
    {...filter('sort','sort','Order by',[['latest','Latest'],['newest','Newest'],['topview','Popular (Top read)']]),supportsDirection:false},
    filter('singleSelect','status','Status',[['all','All'],['completed','Completed'],['ongoing','Ongoing']]),
    filter('singleSelect','genre','Category',genreOptions),
  ];
}

export function searchPath({searchTerm = '',page = 1,selectedFilters = {}} = {}) {
  const q = searchTerm.trim();
  const genre = selectedFilters.genre?.[0];
  const status = selectedFilters.status?.[0];
  const selectedOrder = selectedFilters.sort?.[0];
  const order = Object.hasOwn(orders,selectedOrder) ? orders[selectedOrder] : undefined;
  const category = genre !== 'all' && genreOptions.some(([key]) => key === genre) ? genre : undefined;
  const state = ['completed','ongoing'].includes(status) ? status : undefined;
  const params = {page:Math.max(1,page)};
  if (!q && !category && !state) return {path:(order ?? orders.latest).path,params};
  return {path:'/search',params:{...params,q:q || undefined,genres:category,status:state,sort:order?.sort}};
}

const imageFields = {src:{attr:'src'},lazy:{attr:'data-src'}};
const resolveImage = (value,base) => {
  const raw = string(value);
  if (!raw) return null;
  try {
    const url = new URL(raw,base);
    return url.protocol === 'https:' ? url.href : null;
  } catch { return null; }
};
const mangaId = (url,base) => new URL(url,base).pathname.match(/^\/manga\/([^/]+)\/?$/u)?.[1];
const listingProjection = {selector:'h3 > a[href*="/manga/"]',all:true,ascend:2,fields:{
  link:{selector:'h3 a',fields:{href:{attr:'href'},title:{text:true}}},
  image:{selector:'img',fields:imageFields},
}};
const detailsProjection = {fields:{
  title:{selector:'h1',text:true},
  description:{selector:'.prose-summary',text:true},
  cover:{selector:'meta[property="og:image"]',attr:'content'},
  badges:{selector:'h1',ascend:1,fields:{labels:{selector:'div > span',all:true,text:true}}},
  structured:{selector:'script[type="application/ld+json"]',all:true,text:true,normalizeWhitespace:false},
}};
const pagesProjection = {selector:'[data-reader-pages] [data-page] img',all:true,fields:imageFields};

function parseListing(input,base) {
  const seen = new Set();
  return requireArray(input,'MangaGoku cards').flatMap(row => {
    const {href,title} = record(row.link);
    const id = href ? mangaId(href,base) : null;
    const name = string(normalizeText(title));
    if (!id || !name || seen.has(id)) return [];
    seen.add(id);
    const image = record(row.image);
    return [manga({id,title:name,coverUrl:resolveImage(image.lazy ?? image.src,base)})];
  });
}

function parseDetails(input,id,base) {
  const root = requireRecord(input,'MangaGoku details');
  const title = string(normalizeText(root.title));
  if (!title) throw parseError('Mangakakalot title is missing.');
  let book = {};
  for (const script of requireArray(root.structured,'MangaGoku structured data')) {
    let data;
    try { data = record(JSON.parse(script)); } catch { continue; }
    if (data['@type'] !== 'Book') continue;
    book = data;
    break;
  }
  const authors = (Array.isArray(book.author) ? book.author : [book.author])
    .map(author => string(record(author).name)).filter(Boolean);
  const badges = (root.badges?.labels ?? []).map(label => normalizeText(label).toLowerCase());
  const status = ['ongoing','completed','dropped'].find(value => badges.includes(value));
  return manga({id,title,coverUrl:resolveImage(root.cover ?? book.image,base),
    description:string(normalizeText(root.description ?? book.description)),
    author:authors.join(', ') || null,artist:authors.join(', ') || null,status:status ?? null,
    tags:Array.isArray(book.genre) ? book.genre.map(normalizeText).filter(Boolean) : []});
}

export function parseChapters(input,id) {
  const payload = requireRecord(input,'MangaGoku chapter response');
  if (payload.success !== true) return [];
  return requireArray(record(payload.data).chapters ?? [],'MangaGoku chapters').map(value => {
    const row = requireRecord(value,'MangaGoku chapter');
    const slug = string(row.chapter_slug == null ? null : String(row.chapter_slug));
    if (!slug) throw parseError('Mangakakalot chapter slug is missing.');
    const title = string(normalizeText(row.chapter_name == null ? null : String(row.chapter_name))) ?? 'Chapter';
    return chapter({id:`/manga/${id}/${slug}`,title,
      number:finiteNumber(row.chapter_num,finiteNumber(title.match(/(\d+(?:\.\d+)?)/u)?.[1])),
      uploadedAt:isoDate(row.updated_at)});
  });
}

function parsePages(input,base) {
  const rows = requireArray(input,'MangaGoku reader pages');
  if (!rows.length) throw parseError('Mangakakalot pages were not found.');
  return rows.map(({lazy,src},index) => {
    const imageUrl = resolveImage(lazy ?? src,base);
    if (!imageUrl) throw parseError('Mangakakalot page is missing an image.');
    return {imageUrl,index};
  });
}

export default function createMangaKakalot(ctx) {
  const base = ctx.baseUrl;
  function request(path,params = {},responseType = 'text') {
    return ctx.http.request({method:'GET',url:urlWithQuery(path,base,params),responseType,userAgentProfile:'browser',
      headers:{Accept:responseType === 'json' ? 'application/json' : 'text/html,application/xhtml+xml,*/*;q=0.8',Referer:`${base}/`}});
  }
  async function html(path,params,projection) {
    const response = await request(path,params);
    if (typeof response.body !== 'string' || !response.body.trim()) throw parseError('Empty MangaGoku page.');
    const url = response.url ?? urlWithQuery(path,base,params);
    return {url,data:await ctx.html.extract(response.body,{...projection,baseUrl:url})};
  }
  async function listing(path,params) {
    const {data,url} = await html(path,params,listingProjection);
    return parseListing(data,url);
  }
  return {
    async getFilters() { return buildFilters(); },
    getPopular: ({page = 1} = {}) => listing(orders.topview.path,{page:Math.max(1,page)}),
    getLatest: ({page = 1} = {}) => listing(orders.latest.path,{page:Math.max(1,page)}),
    search(query) {
      const {path,params} = searchPath(query);
      return listing(path,params);
    },
    async getDetails({mangaId:id}) {
      const {data,url} = await html(`/manga/${id}`,{},detailsProjection);
      return parseDetails(data,mangaId(url,base) ?? id,url);
    },
    async getChapters({mangaId:id}) {
      const {body} = await request(`/api/manga/${id}/chapters`,{limit:'-1'},'json');
      return parseChapters(body,id);
    },
    async getPages({chapterId:id}) {
      const path = new URL(id,base).pathname;
      if (!/^\/manga\/[^/]+\/[^/]+\/?$/u.test(path)) throw parseError('Invalid Mangakakalot chapter ID.');
      const {data,url} = await html(path,{},pagesProjection);
      return parsePages(data,url);
    },
  };
}
