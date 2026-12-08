# Verify the exact files downloaded from the build jobs before uploading to GitHub.
require 'base64'
require 'digest'
require 'yaml'

tag, directory = ARGV
version = tag.delete_prefix('v')
installer = "SuperWiki-Setup-#{version}-x64.exe"
downloads = {
  'macOS · Apple 芯片（M 系列）' => "SuperWiki-#{version}-arm64-mac.zip",
  'Windows · x64（Intel 或 AMD）' => installer,
  'Ubuntu / Debian · amd64（64 位 Intel 或 AMD）' => "SuperWiki-#{version}-amd64.deb",
  '仅使用命令行工具（CLI）' => "superwiki-#{version}.tgz",
}
expected = downloads.values + ["#{installer}.blockmap", 'latest.yml']
Dir.chdir(directory) do
  abort '发行附件列表不匹配' unless Dir.children('.').sort == expected.sort
  expected.each { |name| abort "附件为空：#{name}" unless File.file?(name) && File.size?(name) }

  manifest = YAML.safe_load(File.read('latest.yml'))
  abort 'Windows 更新清单版本不匹配' unless manifest.fetch('version') == version
  files = manifest.fetch('files')
  abort 'Windows 更新清单的安装包不匹配' unless files.size == 1 && files.first.fetch('url') == installer
  entry = files.first
  digest = Base64.strict_encode64(Digest::SHA512.file(installer).digest)
  abort 'Windows 安装包长度或摘要与清单不符' unless entry.fetch('size') == File.size(installer) && entry.fetch('sha512') == digest
  abort 'Windows 更新清单的兼容字段不一致' unless manifest.fetch('path') == installer && manifest.fetch('sha512') == digest
end

base = "#{ENV.fetch('GITHUB_SERVER_URL')}/#{ENV.fetch('GITHUB_REPOSITORY')}/releases/download/#{tag}"
puts '## 选择下载包', '', '| 使用平台 | 下载文件 |', '| --- | --- |'
downloads.each do |platform, file|
  puts "| #{platform} | [#{file}](#{base}/#{file}) |"
end
puts '', 'Mac 用户可在苹果菜单 →「关于本机」中查看芯片型号。'
puts '', 'Windows 手动安装只需下载 `.exe`。`latest.yml` 和 `.blockmap` 供客户端自动更新使用。'
