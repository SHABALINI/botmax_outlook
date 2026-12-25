import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

export function tokenVault(hex: string) {
  if (!/^[a-f0-9]{64}$/i.test(hex)) throw new Error('Некорректный ключ');
  const key = Buffer.from(hex, 'hex');
  return {
    encrypt(token: string, subject: string) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      cipher.setAAD(Buffer.from('gmail:' + subject));
      const data = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64url');
    },
    decrypt(value: string, subject: string) {
      const data = Buffer.from(value, 'base64url');
      if (data.length <= 28 || data.toString('base64url') !== value) throw new Error('Повреждены данные');
      const cipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
      cipher.setAAD(Buffer.from('gmail:' + subject));
      cipher.setAuthTag(data.subarray(12, 28));
      return Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString('utf8');
    },
  };
}
