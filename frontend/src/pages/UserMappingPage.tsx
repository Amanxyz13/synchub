/**
 * frontend/src/pages/UserMappingPage.tsx
 * ----------------------------------------
 * Manage ONES ↔ Jira user mappings for person reconciliation.
 * Auto-match by email, or add mappings manually.
 */

import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Users, Zap, Plus, Trash2, CheckCircle } from 'lucide-react';
import { api } from '@/lib/api';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card, CardContent } from '@/components/ui/Card';
import { Modal } from '@/components/ui/Modal';
import { useToast } from '@/components/ui/Toast';

export default function UserMappingPage() {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [showAddModal, setShowAddModal] = useState(false);
  const [newUser, setNewUser] = useState({ ones_uuid: '', jira_account_id: '', email: '', display_name: '' });

  const { data, isLoading } = useQuery({
    queryKey: ['user-mappings'],
    queryFn: () => api.userMappings.getAll(),
  });
  const users = data?.data || [];

  const autoMatchMutation = useMutation({
    mutationFn: () => api.userMappings.autoMatch(),
    onSuccess: (res: any) => {
      queryClient.invalidateQueries({ queryKey: ['user-mappings'] });
      toast({
        title: `Auto-matched ${res.data?.matched || 0} users`,
        description: `${res.data?.unmatched || 0} users could not be matched by email`,
        variant: 'success',
      });
    },
    onError: (err: any) => {
      toast({ title: 'Auto-match failed', description: err.message, variant: 'error' });
    },
  });

  const createMutation = useMutation({
    mutationFn: () => api.userMappings.create(newUser),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['user-mappings'] });
      setShowAddModal(false);
      setNewUser({ ones_uuid: '', jira_account_id: '', email: '', display_name: '' });
      toast({ title: 'User mapping added', variant: 'success' });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: number) => api.userMappings.delete(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['user-mappings'] });
      toast({ title: 'User mapping removed', variant: 'success' });
    },
  });

  const verifyMutation = useMutation({
    mutationFn: ({ id, verified }: { id: number; verified: boolean }) =>
      api.userMappings.update(id, { verified }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['user-mappings'] });
    },
  });

  return (
    <div className="p-6 space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">User Mapping</h1>
          <p className="text-sm text-gray-500 mt-1">
            Match ONES users to Jira users for assignee sync. Auto-match works by email.
          </p>
        </div>
        <div className="flex gap-2">
          <Button
            variant="outline"
            onClick={() => autoMatchMutation.mutate()}
            disabled={autoMatchMutation.isPending}
            className="flex items-center gap-2"
          >
            <Zap className={`w-4 h-4 ${autoMatchMutation.isPending ? 'animate-spin' : ''}`} />
            Auto-Match by Email
          </Button>
          <Button onClick={() => setShowAddModal(true)} className="flex items-center gap-2">
            <Plus className="w-4 h-4" />
            Add Mapping
          </Button>
        </div>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-3 gap-4">
        {[
          { label: 'Total Mapped', value: users.length, color: 'text-indigo-600' },
          { label: 'Auto-matched', value: users.filter((u: any) => u.auto_matched).length, color: 'text-blue-600' },
          { label: 'Verified', value: users.filter((u: any) => u.verified).length, color: 'text-green-600' },
        ].map(s => (
          <div key={s.label} className="bg-white border border-gray-200 rounded-xl p-4 text-center">
            <div className={`text-3xl font-bold ${s.color}`}>{s.value}</div>
            <div className="text-xs text-gray-500 mt-1">{s.label}</div>
          </div>
        ))}
      </div>

      {/* Table */}
      <Card>
        <CardContent className="p-0">
          {isLoading ? (
            <div className="p-8 text-center text-gray-400">Loading...</div>
          ) : users.length === 0 ? (
            <div className="p-12 text-center">
              <Users className="w-12 h-12 text-gray-200 mx-auto mb-3" />
              <p className="text-gray-500 font-medium">No user mappings yet</p>
              <p className="text-gray-400 text-sm mt-1">
                Click "Auto-Match by Email" to automatically match users, or add them manually.
              </p>
            </div>
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b bg-gray-50 text-xs text-gray-500 uppercase tracking-wide">
                  <th className="px-4 py-3 text-left">Display Name</th>
                  <th className="px-4 py-3 text-left">Email</th>
                  <th className="px-4 py-3 text-left">ONES UUID</th>
                  <th className="px-4 py-3 text-left">Jira Account ID</th>
                  <th className="px-4 py-3 text-center">Auto</th>
                  <th className="px-4 py-3 text-center">Verified</th>
                  <th className="px-4 py-3 text-center">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {users.map((u: any) => (
                  <tr key={u.id} className="hover:bg-gray-50">
                    <td className="px-4 py-3 font-medium text-gray-900">
                      {u.display_name || '—'}
                    </td>
                    <td className="px-4 py-3 text-gray-600">{u.email || '—'}</td>
                    <td className="px-4 py-3 font-mono text-xs text-purple-700">
                      {u.ones_uuid.substring(0, 16)}…
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-sky-700">
                      {u.jira_account_id.substring(0, 16)}…
                    </td>
                    <td className="px-4 py-3 text-center">
                      {u.auto_matched && (
                        <Badge variant="info">Auto</Badge>
                      )}
                    </td>
                    <td className="px-4 py-3 text-center">
                      <button
                        onClick={() => verifyMutation.mutate({ id: u.id, verified: !u.verified })}
                        className={`${u.verified ? 'text-green-500' : 'text-gray-300 hover:text-green-400'}`}
                        title={u.verified ? 'Click to unverify' : 'Click to verify'}
                      >
                        <CheckCircle className="w-5 h-5 mx-auto" />
                      </button>
                    </td>
                    <td className="px-4 py-3 text-center">
                      <button
                        onClick={() => deleteMutation.mutate(u.id)}
                        className="text-red-400 hover:text-red-600"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </CardContent>
      </Card>

      {/* Add Modal */}
      <Modal
        open={showAddModal}
        onClose={() => setShowAddModal(false)}
        title="Add User Mapping"
        footer={
          <div className="flex gap-2 justify-end">
            <Button variant="ghost" onClick={() => setShowAddModal(false)}>Cancel</Button>
            <Button
              onClick={() => createMutation.mutate()}
              disabled={createMutation.isPending || !newUser.ones_uuid || !newUser.jira_account_id}
            >
              {createMutation.isPending ? 'Adding...' : 'Add Mapping'}
            </Button>
          </div>
        }
      >
        <div className="space-y-4">
          {[
            { label: 'ONES User UUID', key: 'ones_uuid', placeholder: 'e.g. user-uuid-here', color: 'purple' },
            { label: 'Jira Account ID', key: 'jira_account_id', placeholder: 'e.g. 5b10a2844c20165700ede21g', color: 'sky' },
            { label: 'Email (optional)', key: 'email', placeholder: 'user@company.com', color: 'gray' },
            { label: 'Display Name (optional)', key: 'display_name', placeholder: 'Alice Smith', color: 'gray' },
          ].map(f => (
            <div key={f.key}>
              <label className={`block text-xs font-medium text-${f.color}-700 mb-1`}>{f.label}</label>
              <input
                type="text"
                value={(newUser as any)[f.key]}
                onChange={e => setNewUser(p => ({ ...p, [f.key]: e.target.value }))}
                placeholder={f.placeholder}
                className={`w-full px-3 py-2 text-sm border border-${f.color}-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-${f.color}-400 font-mono`}
              />
            </div>
          ))}
        </div>
      </Modal>
    </div>
  );
}
