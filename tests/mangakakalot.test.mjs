import test from 'node:test';
import assert from 'node:assert/strict';
import createSource from '../src/index.mjs';
import {searchPath} from '../src/sources/mangakakalot.mjs';
import {sourceDefinitions} from '../src/definitions.mjs';
import {extractHtml} from '../tools/diagnostics/html_projection.mjs';

const source = sourceDefinitions().find(source => source.id === 'en.mangakakalot');
const id = 'demo';
const chapterId = '/manga/demo/chapter-1-5';
const cover = 'https://img-r1.2xstorage.com/thumb/demo.webp';
const page = 'https://imgs-2.2xstorage.com/demo/1/0.webp';

test('MangaGoku maps retained filter IDs to search parameters that can be combined with text', () => {
  assert.deepEqual(searchPath({searchTerm:' One: Piece!! ',page:2,selectedFilters:{
    genre:['action'],status:['ongoing'],sort:['topview'],
  }}),{path:'/search',params:{page:2,q:'One: Piece!!',genres:'action',status:'ongoing',sort:'views'}});
  assert.deepEqual(searchPath({selectedFilters:{sort:['topview']}}),{path:'/manga-list/hot-manga',params:{page:1}});
});

test('Mangakakalot reads MangaGoku cards, metadata and reader pages with existing title and chapter IDs',async () => {
  const requests = [];
  const reader = `<img src="https://example.org/unrelated.jpg">
    <div data-reader-pages><div data-page="0"><img src="${page}"></div>
    <div data-page="1"><img src="/placeholder.jpg" data-src="/pages/2.webp"></div></div>`;
  const title = `<meta property="og:image" content="${cover}">
    <div><div><span>Manga</span><span>Ongoing</span></div><h1>Demo</h1></div>
    <div class="prose-summary">Title description</div>
    <script type="application/ld+json">{"@type":"Book","author":[{"name":"Writer"}],"genre":["Action"]}</script>`;
  const cards = `<div><img src="${cover}"><h3><a href="/manga/demo">Demo</a></h3></div>`;
  const adapter = createSource({
    sourceId:source.id,baseUrl:source.baseUrl,
    http:{request:async request => {
      requests.push(request);
      const {pathname} = new URL(request.url);
      const body = {
        '/manga-list/latest-manga':cards,
        '/manga-list/hot-manga':cards,
        '/manga/demo':title,
        '/api/manga/demo/chapters':{success:true,data:{chapters:[
          {chapter_slug:'chapter-1-5',chapter_name:'Chapter 1.5',chapter_num:1.5},
        ]}},
        [chapterId]:reader,
      }[pathname];
      assert.ok(body,pathname);
      return {url:request.url,body};
    }},
    html:{extract:async (body,projection) => extractHtml(body,projection)},
  });
  assert.equal(source.baseUrl,'https://www.mangagoku.com');
  assert.equal(source.media.refererOrigin,source.baseUrl);
  assert.ok(source.network.imageOrigins.includes('https://2xstorage.com'));
  const [entry] = await adapter.getLatest();
  assert.equal(entry.id,id);
  assert.equal(entry.coverUrl,cover);
  assert.equal((await adapter.getPopular())[0].id,id);
  const detail = await adapter.getDetails({mangaId:id});
  assert.equal(detail.id,id);
  assert.equal(detail.description,'Title description');
  assert.equal(detail.coverUrl,cover);
  assert.equal(detail.author,'Writer');
  assert.equal(detail.status,'ongoing');
  assert.deepEqual(detail.tags,['Action']);
  const [chapter] = await adapter.getChapters({mangaId:id});
  assert.equal(chapter.id,chapterId);
  assert.equal(chapter.number,1.5);
  assert.deepEqual(await adapter.getPages({chapterId:chapter.id}),[
    {index:0,imageUrl:page},{index:1,imageUrl:source.baseUrl+'/pages/2.webp'},
  ]);
  assert.ok(requests.every(input => new URL(input.url).origin === source.baseUrl));
  assert.equal(requests.find(input => input.url.includes('/api/')).responseType,'json');
});
