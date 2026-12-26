import {esc,page} from '../identity/views.js';
import type {Profile} from '../identity/store.js';

export function importView(actor:Profile,csrf:string,assets:{id:string;title:string}[]){
 return page('导入 Skill',`<div class="source-import" data-import data-csrf="${esc(csrf)}">
  <p class="wb-lead">只读取指定的 Markdown 文件。核对来源与许可后保存为个人草稿，不运行脚本或发布。</p>
  <div class="source-grid">
   <form method="post" class="wb-paper" data-source autocomplete="off">
    <h2>选择来源</h2>
    <fieldset class="source-choices"><legend class="sr-only">来源类型</legend>
     <label><input type="radio" name="kind" value="local" checked>本机文件</label>
     <label><input type="radio" name="kind" value="github">GitHub 公开仓库</label>
    </fieldset>
    <fieldset data-local>
     <label>SKILL.md 或 Markdown 文件<input type="file" name="markdown" accept=".md" required></label>
     <label>文件许可<select name="license">
      <option value="unknown">许可不明 · 只存自写笔记</option><option value="own">本人原创并有权使用</option>
      <option>MIT</option><option>Apache-2.0</option><option>BSD-2-Clause</option><option>BSD-3-Clause</option><option>CC0-1.0</option>
     </select></label>
     <p data-local-hint>文件正文留在本机。只把文件名和你填写的内容交给本站核对。</p>
    </fieldset>
    <fieldset data-github hidden disabled>
     <label>仓库<input name="repo" placeholder="组织名/仓库名" maxlength="140" required></label>
     <label>固定提交 SHA<input name="commit" placeholder="40 位小写十六进制" pattern="[a-f0-9]{40}" required></label>
     <label>子目录<input name="directory" placeholder="skills/example" maxlength="120" required></label>
     <label>目录内的文件名<input name="filename" value="SKILL.md" maxlength="100" required></label>
     <p>本站将向 GitHub 读取指定提交的目录和文件，不发送账号凭据。文件开头没有可识别的许可声明时，仅留链接和自写笔记。</p>
    </fieldset>
    <label>方法名称（可选）<input name="title" maxlength="120" placeholder="同一文件的不同方法请分别命名"></label>
    <label>自写笔记<textarea name="note" rows="3" maxlength="800" placeholder="记录适用场景和你自己的理解"></textarea></label>
    <button class="primary" type="submit">预览并比较</button>
   </form>
   <div class="wb-paper source-comparison" data-compare hidden></div>
   <aside class="wb-paper" aria-label="导入核对">
    <h2 tabindex="-1" data-review-heading>核对后保存</h2>
    <p data-empty>预览后可对照已有工作稿。相似内容仅供比较，不会建立依赖。</p>
    <div data-review hidden>
     <div data-summary></div>
     <label class="source-check"><input type="checkbox" data-rights><span>我已核实许可和内容，确认有权保存以上材料</span></label>
     <div class="wb-actions">
      <button class="secondary" data-cancel>取消</button>
      <button class="primary" data-save disabled>确认保存私稿</button>
     </div>
    </div>
    <div data-result></div>
    <p role="status" data-status></p><p tabindex="-1" role="alert" data-error></p>
   </aside>
  </div>
  <section class="wb-paper source-links" id="source-relations">
   <h2>核对资产关系</h2>
   <p>选择自己的资产，依据正文中的“依赖、调用、替代”核对方向。确认后仅自己可见。</p>
   <form method="post" data-load autocomplete="off">
    <label>最近编辑的资产<select name="recent">
     <option value="">按资产 ID 查找</option>
     ${assets.map(a=>'<option value="'+esc(a.id)+'">'+esc(a.title||'未命名资产')+'</option>').join('')}
    </select></label>
    <label data-by-id>当前资产 ID<input name="asset" required placeholder="粘贴自己的资产 ID" spellcheck="false"></label>
    <button type="submit" class="secondary">查看关系</button>
   </form>
   <p role="status" data-link-status></p><p tabindex="-1" role="alert" data-link-error></p>
   <div data-links></div>
  </section>
 </div>`,actor,csrf,'<link rel="stylesheet" href="/source-import.css"><script type="module" src="/source-import.mjs"></script>');
}
