// Reads one file from a (private) GitHub repository with a read-only token.

export async function fetchGithubFile({ owner, repo, branch = 'main', path, token }) {
  const filePath = path.split('/').map(encodeURIComponent).join('/');
  const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${filePath}?ref=${encodeURIComponent(branch)}`;
  let res;
  try {
    res = await fetch(url, {
      headers: { Accept: 'application/vnd.github.raw+json', Authorization: `Bearer ${token}` },
      cache: 'no-store',
    });
  } catch {
    throw new Error('连不上 GitHub，检查一下网络。');
  }
  if (res.status === 401) throw new Error('令牌无效或已过期，重新生成一个。');
  if (res.status === 403) throw new Error('令牌没有权限读这个仓库（Contents 要设成 Read-only），或者请求太频繁，过一会儿再试。');
  if (res.status === 404) throw new Error('找不到仓库或文件。检查用户名、仓库名、分支和文件路径，还有令牌是不是选了这个仓库。');
  if (!res.ok) throw new Error(`GitHub 返回错误 ${res.status}。`);
  return res.text();
}
