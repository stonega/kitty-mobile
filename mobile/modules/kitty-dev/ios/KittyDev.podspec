Pod::Spec.new do |s|
  s.name = 'KittyDev'
  s.version = '1.0.0'
  s.summary = 'Loopback web previews for Kitty Mobile'
  s.author = 'Kitty Mobile contributors'
  s.homepage = 'https://github.com/stonega/kitty-mobile'
  s.license = 'GPL-3.0-or-later'
  s.source = { :git => 'https://github.com/stonega/kitty-mobile.git' }
  s.platform = :ios, '16.4'
  s.swift_version = '5.9'
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '*.swift'
  s.frameworks = 'Network'
end
