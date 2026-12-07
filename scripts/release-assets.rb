# Verify the exact files downloaded from the build jobs before uploading to GitHub.
require 'base64'
require 'digest'
require 'yaml'

tag, directory = ARGV
version = tag.delete_prefix('v')
installer = "SuperWiki-Setup-#{version}-x64.exe"
expected = [
  "SuperWiki-#{version}-amd64.deb",
  "SuperWiki-#{version}-arm64-mac.zip",
  installer,
  "#{installer}.blockmap",
  'latest.yml',
  "superwiki-#{version}.tgz",
]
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
