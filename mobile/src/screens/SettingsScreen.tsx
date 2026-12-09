import React, { useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { Ionicons } from '@expo/vector-icons';
import { checkHealth, fetchSessions } from '../lib/api';
import type { ServerConfig } from '../types/kitty';

interface SettingsScreenProps {
  initialConfig: ServerConfig | null;
  onSave: (config: ServerConfig) => Promise<void>;
  onBack: () => void;
}

export function SettingsScreen({ initialConfig, onSave, onBack }: SettingsScreenProps) {
  const [url, setUrl] = useState(initialConfig?.url ?? '');
  const [token, setToken] = useState(initialConfig?.token ?? '');
  const [testing, setTesting] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [permission, requestPermission] = useCameraPermissions();

  const handleOpenScanner = async () => {
    if (!permission?.granted) {
      const res = await requestPermission();
      if (!res.granted) {
        setStatusMsg({ ok: false, text: '需要相机权限才能扫描配对二维码' });
        return;
      }
    }
    setScannerOpen(true);
  };

  const handleBarcodeScanned = ({ data }: { data: string }) => {
    try {
      const parsed = JSON.parse(data);
      if (parsed.url && typeof parsed.url === 'string') {
        setUrl(parsed.url);
      }
      if (parsed.token && typeof parsed.token === 'string') {
        setToken(parsed.token);
      }
      setScannerOpen(false);
      setStatusMsg({ ok: true, text: '已从二维码填入连接信息，请点击测试并保存' });
    } catch {
      setScannerOpen(false);
      setStatusMsg({ ok: false, text: '二维码格式无法识别' });
    }
  };

  const handleTestAndSave = async () => {
    const trimmedUrl = url.trim();
    const trimmedToken = token.trim();
    if (!trimmedUrl) {
      setStatusMsg({ ok: false, text: '请先填写服务器地址' });
      return;
    }
    setTesting(true);
    setStatusMsg(null);
    try {
      await checkHealth(trimmedUrl);
      const sessions = await fetchSessions({ url: trimmedUrl, token: trimmedToken });
      await onSave({ url: trimmedUrl, token: trimmedToken });
      setStatusMsg({
        ok: true,
        text: `连接成功！发现 ${sessions.instances.length} 个 Kitty 实例`,
      });
      setTimeout(onBack, 600);
    } catch (err) {
      setStatusMsg({
        ok: false,
        text: err instanceof Error ? err.message : '连接失败',
      });
    } finally {
      setTesting(false);
    }
  };

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <TouchableOpacity onPress={onBack} style={styles.backBtn}>
          <Ionicons name="chevron-back" size={22} color="#e6edf3" />
        </TouchableOpacity>
        <Text style={styles.headerTitle}>服务器连接</Text>
        <View style={{ width: 34 }} />
      </View>

      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <TouchableOpacity onPress={handleOpenScanner} style={styles.qrBtn}>
          <Ionicons name="qr-code-outline" size={22} color="#79c0ff" />
          <Text style={styles.qrBtnText}>扫描 kitty-bridge 配对二维码</Text>
        </TouchableOpacity>

        <View style={styles.field}>
          <Text style={styles.label}>服务器地址 (URL)</Text>
          <TextInput
            value={url}
            onChangeText={setUrl}
            placeholder="https://kitty.example.com"
            placeholderTextColor="#6e7681"
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            style={styles.input}
          />
          <Text style={styles.hint}>
            支持 Cloudflare Tunnel 公网域名或局域网地址（如 http://192.168.1.10:8787）
          </Text>
        </View>

        <View style={styles.field}>
          <Text style={styles.label}>Auth Token</Text>
          <TextInput
            value={token}
            onChangeText={setToken}
            placeholder="粘贴 kitty-bridge 启动时输出的 token"
            placeholderTextColor="#6e7681"
            autoCapitalize="none"
            autoCorrect={false}
            secureTextEntry
            style={styles.input}
          />
        </View>

        {statusMsg && (
          <View
            style={[
              styles.statusBox,
              statusMsg.ok ? styles.statusOk : styles.statusErr,
            ]}
          >
            <Text style={statusMsg.ok ? styles.statusTextOk : styles.statusTextErr}>
              {statusMsg.text}
            </Text>
          </View>
        )}

        <TouchableOpacity
          onPress={handleTestAndSave}
          disabled={testing}
          style={[styles.saveBtn, testing && { opacity: 0.6 }]}
        >
          {testing ? (
            <ActivityIndicator color="#ffffff" />
          ) : (
            <Text style={styles.saveBtnText}>测试并保存</Text>
          )}
        </TouchableOpacity>
      </ScrollView>

      <Modal visible={scannerOpen} animationType="slide">
        <View style={styles.scannerContainer}>
          <CameraView
            style={StyleSheet.absoluteFill}
            facing="back"
            barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
            onBarcodeScanned={handleBarcodeScanned}
          />
          <View style={styles.scannerOverlay}>
            <Text style={styles.scannerHint}>对准电脑终端中 kitty-bridge 打印的二维码</Text>
            <TouchableOpacity
              onPress={() => setScannerOpen(false)}
              style={styles.cancelScanBtn}
            >
              <Text style={styles.cancelScanText}>取消</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#0d1117',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 10,
    paddingVertical: 12,
    backgroundColor: '#161b22',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#30363d',
  },
  backBtn: {
    width: 34,
    height: 34,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitle: {
    color: '#e6edf3',
    fontSize: 17,
    fontWeight: '700',
  },
  content: {
    padding: 16,
    gap: 18,
  },
  qrBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    paddingVertical: 14,
    borderRadius: 12,
    backgroundColor: '#1f6feb22',
    borderWidth: 1,
    borderColor: '#388bfd',
  },
  qrBtnText: {
    color: '#79c0ff',
    fontSize: 15,
    fontWeight: '600',
  },
  field: {
    gap: 6,
  },
  label: {
    color: '#e6edf3',
    fontSize: 14,
    fontWeight: '600',
  },
  input: {
    paddingHorizontal: 12,
    paddingVertical: 12,
    borderRadius: 10,
    backgroundColor: '#161b22',
    borderWidth: 1,
    borderColor: '#30363d',
    color: '#e6edf3',
    fontSize: 15,
  },
  hint: {
    color: '#8b949e',
    fontSize: 12,
    lineHeight: 17,
  },
  statusBox: {
    padding: 12,
    borderRadius: 10,
    borderWidth: 1,
  },
  statusOk: {
    backgroundColor: '#23863622',
    borderColor: '#3fb950',
  },
  statusErr: {
    backgroundColor: '#f8514922',
    borderColor: '#f85149',
  },
  statusTextOk: {
    color: '#56d364',
    fontSize: 13,
  },
  statusTextErr: {
    color: '#ff7b72',
    fontSize: 13,
  },
  saveBtn: {
    marginTop: 6,
    paddingVertical: 14,
    borderRadius: 12,
    backgroundColor: '#238636',
    alignItems: 'center',
  },
  saveBtnText: {
    color: '#ffffff',
    fontSize: 16,
    fontWeight: '700',
  },
  scannerContainer: {
    flex: 1,
    backgroundColor: '#000',
  },
  scannerOverlay: {
    position: 'absolute',
    bottom: 48,
    left: 20,
    right: 20,
    alignItems: 'center',
    gap: 16,
  },
  scannerHint: {
    color: '#ffffff',
    fontSize: 14,
    backgroundColor: '#000000aa',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 8,
    overflow: 'hidden',
  },
  cancelScanBtn: {
    paddingHorizontal: 28,
    paddingVertical: 12,
    borderRadius: 10,
    backgroundColor: '#21262d',
  },
  cancelScanText: {
    color: '#ffffff',
    fontSize: 15,
    fontWeight: '600',
  },
});
