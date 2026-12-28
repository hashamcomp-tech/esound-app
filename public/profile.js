// Profile photo: shown in the sidebar and set from the Settings page. A person
// can choose one from their device or, on a phone, take a new one with the
// camera. Uses authFetch, showToast and auth from app.js.

// The round avatar in the sidebar: the photo if there is one, else the first
// letter of the username.
function showAvatar(user) {
    const avatar = document.getElementById('user-avatar');
    const photo = user?.avatar;
    avatar.classList.toggle('has-photo', Boolean(photo));
    avatar.style.backgroundImage = photo ? `url("${photo}")` : '';
    avatar.textContent = photo ? '' : (user?.username?.[0] || '?');
}

function renderProfilePhoto() {
    const box = document.getElementById('settings-avatar');
    const photo = auth.user?.avatar;
    box.style.backgroundImage = photo ? `url("${photo}")` : '';
    box.textContent = photo ? '' : (auth.user?.username?.[0] || '?');
    document.getElementById('remove-photo-btn').classList.toggle('hidden', !photo);
    // A camera is worth offering only where one is likely: a phone or tablet
    const hasCamera = /Android|iPhone|iPad|Mobile/.test(navigator.userAgent);
    document.getElementById('take-photo-btn').classList.toggle('hidden', !hasCamera);
}

async function uploadProfilePhoto(file) {
    if (!file) return;
    const userId = auth.user?.id;
    setPhotoBusy(true);
    try {
        const body = new FormData();
        body.append('photo', file);
        const res = await authFetch('/api/profile/photo', { method: 'POST', body });
        if (!res || auth.user?.id !== userId) return;
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Could not save that photo.');
        auth.user.avatar = data.avatar;
        await saveUserPhoto();
        showAvatar(auth.user);
        renderProfilePhoto();
    } catch (err) {
        console.error(err);
        showToast(err.message || 'Could not save that photo.', 'error');
    } finally {
        setPhotoBusy(false);
    }
}

async function removeProfilePhoto() {
    const userId = auth.user?.id;
    setPhotoBusy(true);
    try {
        const res = await authFetch('/api/profile/photo', { method: 'DELETE' });
        if (!res || auth.user?.id !== userId) return;
        if (!res.ok) throw new Error('Could not remove the photo.');
        auth.user.avatar = null;
        await saveUserPhoto();
        showAvatar(auth.user);
        renderProfilePhoto();
    } catch (err) {
        console.error(err);
        showToast('Could not remove the photo. Check your connection.', 'error');
    } finally {
        setPhotoBusy(false);
    }
}

// Keep the cached user (used offline) in step with the new photo
async function saveUserPhoto() {
    try { if (auth.user) await idb.saveUser(auth.user); } catch { /* best effort */ }
}

function setPhotoBusy(busy) {
    document.querySelectorAll('.profile-photo-actions button').forEach(b => { b.disabled = busy; });
}

document.getElementById('choose-photo-btn').addEventListener('click', () => document.getElementById('photo-choose').click());
document.getElementById('take-photo-btn').addEventListener('click', () => document.getElementById('photo-camera').click());
document.getElementById('remove-photo-btn').addEventListener('click', removeProfilePhoto);
for (const id of ['photo-choose', 'photo-camera']) {
    document.getElementById(id).addEventListener('change', (e) => {
        const file = e.target.files[0];
        e.target.value = ''; // so picking the same file again still fires
        uploadProfilePhoto(file);
    });
}
