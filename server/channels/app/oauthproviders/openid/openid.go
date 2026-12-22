// Copyright (c) 2015-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

package oauthopenid

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/mattermost/mattermost/server/public/model"
	"github.com/mattermost/mattermost/server/public/shared/mlog"
	"github.com/mattermost/mattermost/server/public/shared/request"
	"github.com/mattermost/mattermost/server/v8/einterfaces"
)

// OpenIDProvider is a generic OpenID Connect relying party. It covers the
// "openid" SSO service (OpenIdSettings) and any other OAuth service whose
// configured scope contains "openid", since the sign-in flow resolves those
// to this provider.
type OpenIDProvider struct {
	discoveryMu    sync.Mutex
	discoveryCache map[string]discoveryCacheEntry
}

type discoveryCacheEntry struct {
	doc       *oidcDiscoveryDocument
	fetchedAt time.Time
}

// oidcDiscoveryDocument is the subset of the OpenID Connect discovery
// document (RFC 8414 / OpenID Connect Discovery 1.0) the provider needs.
type oidcDiscoveryDocument struct {
	Issuer                string `json:"issuer"`
	AuthorizationEndpoint string `json:"authorization_endpoint"`
	TokenEndpoint         string `json:"token_endpoint"`
	UserinfoEndpoint      string `json:"userinfo_endpoint"`
}

// oidcClaims are the standard claims carried by an ID token and/or the
// userinfo response. Providers may add their own; unknown fields are ignored.
type oidcClaims struct {
	Sub               string   `json:"sub"`
	ID                string   `json:"id"`
	PreferredUsername string   `json:"preferred_username"`
	Username          string   `json:"username"`
	Nickname          string   `json:"nickname"`
	Name              string   `json:"name"`
	GivenName         string   `json:"given_name"`
	FamilyName        string   `json:"family_name"`
	Email             string   `json:"email"`
	EmailVerified     bool     `json:"email_verified"`
	Groups            []string `json:"groups"`
}

// authData returns the stable identifier of the user at the provider: the
// "sub" claim, which is immutable for the life of the account.
func (c *oidcClaims) authData() string {
	if c.Sub != "" {
		return c.Sub
	}
	return c.ID
}

func init() {
	einterfaces.RegisterOAuthProvider(model.ServiceOpenid, &OpenIDProvider{discoveryCache: map[string]discoveryCacheEntry{}})
}

func (op *OpenIDProvider) GetSSOSettings(rctx request.CTX, config *model.Config, service string) (*model.SSOSettings, error) {
	sso := config.GetSSOService(service)
	if sso == nil {
		return nil, errors.New("no SSO settings for service " + service)
	}

	// Only OpenID Connect settings support discovery; other services keep
	// their explicit endpoints untouched.
	if service != model.ServiceOpenid {
		return sso, nil
	}

	resolved, err := op.resolveEndpoints(rctx, sso)
	if err != nil {
		return nil, err
	}
	return resolved, nil
}

// resolveEndpoints returns a copy of sso whose empty endpoint fields are
// filled from the provider's discovery document. The configured settings are
// never mutated.
func (op *OpenIDProvider) resolveEndpoints(rctx request.CTX, sso *model.SSOSettings) (*model.SSOSettings, error) {
	if model.SafeDereference(sso.AuthEndpoint) != "" &&
		model.SafeDereference(sso.TokenEndpoint) != "" &&
		model.SafeDereference(sso.UserAPIEndpoint) != "" {
		return sso, nil
	}

	discoveryURL := model.SafeDereference(sso.DiscoveryEndpoint)
	if discoveryURL == "" {
		return sso, nil
	}

	doc, err := op.fetchDiscovery(rctx, discoveryURL)
	if err != nil {
		return nil, err
	}

	resolved := *sso
	if model.SafeDereference(resolved.AuthEndpoint) == "" {
		resolved.AuthEndpoint = new(doc.AuthorizationEndpoint)
	}
	if model.SafeDereference(resolved.TokenEndpoint) == "" {
		resolved.TokenEndpoint = new(doc.TokenEndpoint)
	}
	if model.SafeDereference(resolved.UserAPIEndpoint) == "" {
		resolved.UserAPIEndpoint = new(doc.UserinfoEndpoint)
	}
	return &resolved, nil
}

func (op *OpenIDProvider) fetchDiscovery(rctx request.CTX, discoveryURL string) (*oidcDiscoveryDocument, error) {
	op.discoveryMu.Lock()
	if entry, ok := op.discoveryCache[discoveryURL]; ok && time.Since(entry.fetchedAt) < 10*time.Minute {
		op.discoveryMu.Unlock()
		return entry.doc, nil
	}
	op.discoveryMu.Unlock()

	req, err := http.NewRequest(http.MethodGet, discoveryURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/json")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return nil, errors.New("discovery endpoint returned status " + resp.Status)
	}

	var doc oidcDiscoveryDocument
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&doc); err != nil {
		return nil, err
	}
	if doc.AuthorizationEndpoint == "" || doc.TokenEndpoint == "" || doc.UserinfoEndpoint == "" {
		return nil, errors.New("discovery document is missing required endpoints")
	}

	op.discoveryMu.Lock()
	op.discoveryCache[discoveryURL] = discoveryCacheEntry{doc: &doc, fetchedAt: time.Now()}
	op.discoveryMu.Unlock()

	return &doc, nil
}

func (op *OpenIDProvider) GetUserFromJSON(rctx request.CTX, data io.Reader, tokenUser *model.User, settings *model.SSOSettings) (*model.User, error) {
	var claims oidcClaims
	if err := json.NewDecoder(data).Decode(&claims); err != nil {
		return nil, err
	}

	user := userFromClaims(rctx.Logger(), &claims)

	// The userinfo response wins; the ID token (already exchanged server-side
	// over TLS) only fills what userinfo did not carry.
	if tokenUser != nil {
		if user.Username == "" {
			user.Username = tokenUser.Username
		}
		if user.Email == "" {
			user.Email = tokenUser.Email
		}
		if user.FirstName == "" {
			user.FirstName = tokenUser.FirstName
		}
		if user.LastName == "" {
			user.LastName = tokenUser.LastName
		}
		if user.AuthData == nil || *user.AuthData == "" {
			user.AuthData = tokenUser.AuthData
		}
	}

	if user.AuthData == nil || *user.AuthData == "" {
		return nil, errors.New("no stable subject claim (sub) in the provider response")
	}
	if user.Username == "" {
		return nil, errors.New("no username claim in the provider response")
	}
	if user.Email == "" {
		return nil, errors.New("no email claim in the provider response")
	}

	return user, nil
}

// GetUserFromIdToken decodes the claims of an ID token returned by the token
// endpoint. The token is consumed as received from the provider over TLS in
// the authorization-code exchange; its signature is not re-verified here,
// matching how the exchange itself already authenticated the code.
func (op *OpenIDProvider) GetUserFromIdToken(_ request.CTX, idToken string) (*model.User, error) {
	parts := strings.Split(idToken, ".")
	if len(parts) != 3 {
		return nil, errors.New("malformed ID token")
	}
	payload, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return nil, err
	}
	var claims oidcClaims
	if err := json.Unmarshal(payload, &claims); err != nil {
		return nil, err
	}
	return userFromClaims(mlog.CreateConsoleLogger(), &claims), nil
}

func userFromClaims(logger mlog.LoggerIFace, claims *oidcClaims) *model.User {
	user := &model.User{}

	authData := claims.authData()
	user.AuthData = &authData
	user.AuthService = model.ServiceOpenid

	username := claims.PreferredUsername
	if username == "" {
		username = claims.Username
	}
	if username == "" {
		username = claims.Nickname
	}
	if username == "" && claims.Email != "" {
		username = strings.Split(claims.Email, "@")[0]
	}
	user.Username = model.CleanUsername(logger, username)

	user.Email = strings.ToLower(claims.Email)
	user.FirstName = claims.GivenName
	user.LastName = claims.FamilyName
	if user.FirstName == "" && user.LastName == "" && claims.Name != "" {
		splitName := strings.SplitN(claims.Name, " ", 2)
		user.FirstName = splitName[0]
		if len(splitName) == 2 {
			user.LastName = splitName[1]
		}
	}
	if claims.Nickname != "" {
		user.Nickname = claims.Nickname
	}

	return user
}

func (op *OpenIDProvider) IsSameUser(_ request.CTX, dbUser, oauthUser *model.User) bool {
	return dbUser.AuthData != nil && oauthUser.AuthData != nil && *dbUser.AuthData == *oauthUser.AuthData
}
