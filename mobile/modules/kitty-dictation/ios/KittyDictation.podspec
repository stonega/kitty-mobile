Pod::Spec.new do |s|
  s.name = 'KittyDictation'
  s.version = '1.0.0'
  s.summary = 'On-device TinyASR dictation for Kitty Mobile'
  s.author = 'Kitty Mobile contributors'
  s.homepage = 'https://github.com/stonega/kitty-mobile'
  s.license = 'GPL-3.0-or-later'
  s.source = { :git => 'https://github.com/stonega/kitty-mobile.git' }
  s.platform = :ios, '16.4'
  s.swift_version = '5.9'
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  # A local pod does not run prepare_command. Generate the framework before CocoaPods resolves its slices.
  if RUBY_PLATFORM.include?('darwin')
    system('sh', File.join(__dir__, '../native/build.sh'), 'ios') or raise 'TinyASR build failed'
  end
  s.vendored_frameworks = 'TinyASR.xcframework'
  s.source_files = '*.{swift,h,c}'
  s.resources = "../licenses/*.txt"
  s.libraries = 'z'
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES', 'HEADER_SEARCH_PATHS' => '$(inherited) "$(PODS_TARGET_SRCROOT)/TinyASR.xcframework/ios-arm64/Headers"' }
end
