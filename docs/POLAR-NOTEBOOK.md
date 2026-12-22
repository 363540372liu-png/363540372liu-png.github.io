# 科考手记

站点索引内选择「站长登录」。只有 polar_can_write 返回 true 才出现「写下记录」和「我的手稿」。入口为 /admin/write/ 。审核员与作者分别授权。

## 环境配置

1. 在已有互动系统的独立项目执行 supabase/migrations/202612220001_polar_notebook.sql 。这会建立私有手稿表、版本表和非公开图片桶。
2. 在 Supabase 的 Auth URL Configuration 添加此环境的完整 https 回调地址，路径为 /auth/callback/ 。使用原有 Google 或 GitHub 登录。逐一核实目标项目内的身份后，在受信任的 SQL Editor 单独授权。不同项目的 UID 不通用。

   ```sql
   insert into polar_private.writers (user_id)
   values ('替换为当前项目已核实的站长 UUID'::uuid) on conflict do nothing;
   ```

   从该表删除对应行即可撤销云端权限。撤权保留手稿和历史，已下载的本地副本不受影响。

3. 部署 polar-publish 及其依赖。函数自行验证登录令牌并调用 polar_can_write。仅在 Edge Functions Secrets 中配置 POLAR_GITHUB_TOKEN，使用限定本博客仓库、Contents 读写、短有效期的 GitHub fine-grained token。凭据本身可能有写入其他分支的能力，建议使用分支保护。未配置时仍可云端保存。
4. 复用 PUBLIC_POLAR_SUPABASE_URL 和 PUBLIC_POLAR_SUPABASE_KEY。仅在预览构建开启 PUBLIC_POLAR_NOTEBOOK_DEMO=true。试写数据只在本浏览器，与登录后的手稿分开。
5. 测试环境仅写入公开的 preview/notebook-posts 分支，需要预先建好。分支提交不会刷新静态预览。正式项目才会指向 main，通过原有 Pages 流程发布。上线前检查函数中的项目地址、来源白名单、部署权限和文章目录同步配置。

## 写作与验收

- 停止输入约 1.5 秒后自动保存。最近 40 次修改可恢复。版本冲突时另存为副本。网络中断时留在页面，恢复网络后重试保存。共用设备上注意浏览器可能保留未同步内容。
- 仅草稿可发布。灵感和私密记录需先改为草稿。可导出 Markdown 正文，图片须另存。图片支持 JPG、PNG、WebP，单张至多 5 MB，每篇至多 20 张新路径图片。
- 既有文章支持标准 Markdown。MDX、原始 HTML、自定义语法建议继续使用原有 CMS 或 GitHub。发布前核对源码与预览。撤回会移除当前分支的正文，公开 Git 历史、已发布图片和缓存仍可能保留。
- 在独立测试项目验证无权限账号、授权账号、跨设备版本冲突、图片及发布后撤回。运行 pnpm run test:interactions、pnpm run lint、pnpm run format:check、pnpm run build。
