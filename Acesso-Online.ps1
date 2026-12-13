# Mostra a senha apenas para o usuário Windows que criou o ambiente.
$arquivo = Join-Path $env:USERPROFILE '.supabase\shalom-admin.dpapi'
$senha = Get-Content -LiteralPath $arquivo | ConvertTo-SecureString
Write-Host 'Admin Geral - admin@exemplo.com'
Write-Host ([Net.NetworkCredential]::new('', $senha).Password)
