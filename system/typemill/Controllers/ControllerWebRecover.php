<?php

namespace Typemill\Controllers;

use Psr\Http\Message\ServerRequestInterface as Request;
use Psr\Http\Message\ResponseInterface as Response;
use Slim\Routing\RouteContext;
use Typemill\Models\User;
use Typemill\Models\Validation;
use Typemill\Models\Mail;
use Typemill\Models\StorageWrapper;
use Typemill\Static\Translations;
use Typemill\Extensions\ParsedownExtension;

class ControllerWebRecover extends Controller
{
	protected function getAuthPageSettings(): array
	{
		return [
			'authpagebgcolor'        => Validation::colorOrDefault($this->settings['authpagebgcolor'] ?? null, '#0d9488'),
			'authpagetextcolor'      => Validation::colorOrDefault($this->settings['authpagetextcolor'] ?? null, '#ffffff'),
			'authpagerightside'      => $this->settings['authpagerightside'] ?? true,
			'authpagerightbg'        => Validation::colorOrDefault($this->settings['authpagerightbg'] ?? null, '#ffffff'),
			'authpagerighttextcolor' => Validation::colorOrDefault($this->settings['authpagerighttextcolor'] ?? null, '#000000'),
			'authpagerightcontent'   => $this->settings['authpagerightcontent'] ?? '',
			'authpagestacked'        => $this->settings['authpagestacked'] ?? false,
		];
	}

	/**
	 * Client IP for rate limiting: REMOTE_ADDR, upgraded to the first X-Forwarded-For
	 * entry only when REMOTE_ADDR is a configured trusted proxy (same trust model as
	 * the ProxyDetection middleware) -- otherwise the header is client-controlled
	 */
	protected function getClientIp(Request $request, array $settings): string
	{
		$serverParams 	= $request->getServerParams();
		$ip 			= (isset($serverParams['REMOTE_ADDR']) && is_string($serverParams['REMOTE_ADDR'])) ? $serverParams['REMOTE_ADDR'] : '';

		if($ip !== '')
		{
			$trustedProxies = (isset($settings['trustedproxies']) && !empty($settings['trustedproxies'])) ? array_map('trim', explode(',', $settings['trustedproxies'])) : [];

			if(in_array($ip, $trustedProxies) && isset($serverParams['HTTP_X_FORWARDED_FOR']) && is_string($serverParams['HTTP_X_FORWARDED_FOR']))
			{
				$forwardedIp = trim(explode(',', $serverParams['HTTP_X_FORWARDED_FOR'])[0]);

				if(filter_var($forwardedIp, FILTER_VALIDATE_IP))
				{
					$ip = $forwardedIp;
				}
			}
		}

		return $ip;
	}

	public function showRecoverForm(Request $request, Response $response)
	{
	    return $this->c->get('view')->render($response, '/auth/recover.twig', array_merge([
			'captcha' => $this->settings['authcaptcha'] ?? false,
	    ], $this->getAuthPageSettings()));
	}
	
	public function recoverPassword(Request $request, Response $response)
	{
        $params 		= $request->getParsedBody();
		$settings 		= $this->c->get('settings');

		if(!isset($params['email']) OR filter_var($params['email'], \FILTER_VALIDATE_EMAIL) === false )
		{
			$this->c->get('flash')->addMessage('error', Translations::translate('Please enter a valid email.'));

			return $response->withHeader('Location', $this->routeParser->urlFor('auth.recoverform'))->withStatus(302);
		}

		# reset links are built from the configured fqdn only, never from the request:
		# the host header and x-forwarded headers are client controlled and would poison the link
		$baseUrl = '';
		if(isset($settings['fqdn']) && trim($settings['fqdn']) !== '')
		{
			$fqdn 	= trim($settings['fqdn']);
			$fqdn 	= preg_match('#^https?://#i', $fqdn) ? $fqdn : 'https://' . $fqdn;
			$baseUrl = rtrim($fqdn, '/');
		}

		$title 			= Translations::translate('Check your inbox');
		$message 		= Translations::translate('Please check the inbox of your email account for more instructions.');

		# throttle recovery requests per IP and per email: with the captcha disabled the
		# captcha branch in SecurityMiddleware does not run, so this endpoint could
		# otherwise be flooded with recovery mails and token rotations
		$storage 			= new StorageWrapper('\Typemill\Models\Storage');
		$clientIp 			= $this->getClientIp($request, $settings);

		$ipThrottled 		= !$storage->timeoutIsOver('recoverip_' . hash('sha256', $clientIp), 60);
		$mailThrottled 		= !$storage->timeoutIsOver('recovermail_' . hash('sha256', strtolower($params['email'])), 3600);

		if($ipThrottled OR $mailThrottled)
		{
			if(isset($settings['securitylog']) && $settings['securitylog'])
			{
				\Typemill\Static\Helpers::addLogEntry('password recovery request throttled');
			}

			# identical generic response: no mail, no token rotation, no enumeration oracle
			return $this->c->get('view')->render($response, '/auth/recoverconf.twig', array_merge([
				'title' 	=> $title,
				'message'	=> $message
			], $this->getAuthPageSettings()));
		}

		$user 			= new User();
		$requiredUser 	= $user->findUsersByEmail($params['email']);

		if($requiredUser && $baseUrl)
		{
			$user->setUserWithPassword($requiredUser[0]);

			$requiredUser 					= $user->getUserData();
			$recoverdate 					= date("Y-m-d H:i:s");
			$recovertoken 					= bin2hex(random_bytes(32));

			$url 	= $baseUrl . '/tm/reset?username=' . $requiredUser['username'] . '&recovertoken=' . $recovertoken;
			$link 	= '<a href="'. $url . '">' . $url . '</a>';

			# define the headers
			$mail 		= new Mail($settings);

			$subject 	= (isset($settings['recoversubject']) && ($settings['recoversubject'] != '') )  ? $settings['recoversubject'] : 'Recover your password';

			$messagetext	= Translations::translate('Dear user');
			$messagetext 	.= ",<br/><br/>";
			$messagetext	.= Translations::translate('please use the following link to set a new password') . ':';
			if(isset($settings['recovermessage']) && ($settings['recovermessage'] != ''))
			{
				$parsedown 		= new ParsedownExtension($baseUrl);
				$parsedown->setSafeMode(true);

				$contentArray 	= $parsedown->text($settings['recovermessage']);
				$messagetext	= $parsedown->markup($contentArray);
			}

			# separate variable: $message must stay on the generic text for the response
			$mailmessage 	= $messagetext . "<br/><br/>" . $link;

			$send = $mail->send($requiredUser['email'], $subject, $mailmessage);

			if(!$send)
			{
				# never reveal in the response whether the email exists or why sending failed (CWE-204):
				# keep the generic title/message from above and log the reason server-side only
				if(isset($settings['securitylog']) && $settings['securitylog'])
				{
					\Typemill\Static\Helpers::addLogEntry('password recovery email could not be sent: ' . $mail->error);
				}
			}
			else
			{
				# update user
				$user->setValue('recoverdate', $recoverdate);
				# store only the hash of the token at rest; the raw token exists only in the emailed link
				$user->setValue('recovertoken', hash('sha256', $recovertoken));
				$user->updateUser();
			}
			# $title and $message stay on the generic defaults, so the response is identical
			# for registered and unregistered emails
		}
		elseif($requiredUser)
		{
			# no fqdn configured: suppress the email instead of sending a link with a request-derived host
			if(isset($settings['securitylog']) && $settings['securitylog'])
			{
				\Typemill\Static\Helpers::addLogEntry('password recovery suppressed: no fqdn configured');
			}
		}
		elseif(isset($settings['securitylog']) && $settings['securitylog'])
		{
			\Typemill\Static\Helpers::addLogEntry('wrong input for password recovery');
		}

    return $this->c->get('view')->render($response, '/auth/recoverconf.twig', array_merge([
    	'title' 	=> $title,
    	'message'	=> $message
    ], $this->getAuthPageSettings()));
	}

	public function showPasswordResetForm(Request $request, Response $response, $args)
	{
		$params	 		= $request->getQueryParams();
		$securitylog  	= ( isset($this->settings['securitylog']) && $this->settings['securitylog'] ) ? true : false;

		if(!isset($params['username']) OR !is_string($params['username']) OR !isset($params['recovertoken']) OR !is_string($params['recovertoken']))
		{
			if($securitylog)
			{
				\Typemill\Static\Helpers::addLogEntry('wrong password reset link');
			}

			$this->c->get('flash')->addMessage('error', Translations::translate('You tried to open the password reset page but the link was invalid.'));

			return $response->withHeader('Location', $this->routeParser->urlFor('auth.login'))->withStatus(302);		
		}

		$user 			= new User();
		$requiredUser 	= $user->setUserWithPassword($params['username']);

		if(!$requiredUser)
		{
			if($securitylog)
			{
				\Typemill\Static\Helpers::addLogEntry('password reset link user not found');
			}

			$this->c->get('flash')->addMessage('error', Translations::translate('You tried to open the password reset page but the link was invalid.'));

			return $response->withHeader('Location', $this->routeParser->urlFor('auth.login'))->withStatus(302);
		}

		$requiredUser = $user->getUserData();

		if(
			!isset($requiredUser['recovertoken'])
			OR !is_string($requiredUser['recovertoken'])
			OR !is_string($params['recovertoken'])
			OR !hash_equals($requiredUser['recovertoken'], hash('sha256', $params['recovertoken']))
		)
		{
			if($securitylog)
			{
				\Typemill\Static\Helpers::addLogEntry('password reset link wrong token');
			}

			$this->c->get('flash')->addMessage('error', Translations::translate('You tried to open the password reset page but the link was invalid.'));

			return $response->withHeader('Location', $this->routeParser->urlFor('auth.login'))->withStatus(302);
		}

		$recoverdate 	= isset($requiredUser['recoverdate']) ? $requiredUser['recoverdate'] : false;

		if(!$recoverdate)
		{
			$user->unsetValue('recovertoken');
			$user->updateUser();

			if($securitylog)
			{
				\Typemill\Static\Helpers::addLogEntry('password reset link outdated');
			}

			$this->c->get('flash')->addMessage('error', Translations::translate('The link to recover the password was too old. Please create a new one.'));

			return $response->withHeader('Location', $this->routeParser->urlFor('auth.login'))->withStatus(302);
		}

		$now 			= new \DateTime('NOW');
		$recoverdate 	= new \DateTime($recoverdate);

		if(!$recoverdate)
		{
			$user->unsetValue('recovertoken');
			$user->unsetValue('recoverdate');
			$user->updateUser();

			if($securitylog)
			{
				\Typemill\Static\Helpers::addLogEntry('password reset link wrong date format');
			}

			$this->c->get('flash')->addMessage('error', Translations::translate('The link to recover the password was too old. Please create a new one.'));

			return $response->withHeader('Location', $this->routeParser->urlFor('auth.login'))->withStatus(302);
		}

# here we should make the interval editable
		$validDate 		= $recoverdate->add(new \DateInterval('PT1H'));

		if($validDate <= $now)
		{
			$user->unsetValue('recovertoken');
			$user->unsetValue('recoverdate');
			$user->updateUser();

			if($securitylog)
			{
				\Typemill\Static\Helpers::addLogEntry('password reset link outdated');
			}

			$this->c->get('flash')->addMessage('error', Translations::translate('The link to recover the password was too old. Please create a new one.'));

			return $response->withHeader('Location', $this->routeParser->urlFor('auth.login'))->withStatus(302);
		}

    return $this->c->get('view')->render($response, '/auth/reset.twig', array_merge([
		'recovertoken' 	=> $params['recovertoken'],
		'username' 		=> $requiredUser['username']
    ], $this->getAuthPageSettings()));
	}

	public function resetPassword(Request $request, Response $response, $args)
	{
        $params 		= $request->getParsedBody();
		$settings 		= $this->c->get('settings');
		$securitylog 	= ( isset($settings['securitylog']) && $settings['securitylog'] ) ? true : false;

		# throttle reset attempts per IP (a valid token is still required below; this
		# only slows down mass probing of the endpoint)
		$storage 		= new StorageWrapper('\Typemill\Models\Storage');
		$clientIp 		= $this->getClientIp($request, $settings);

		if(!$storage->timeoutIsOver('resetip_' . hash('sha256', $clientIp), 60))
		{
			if($securitylog)
			{
				\Typemill\Static\Helpers::addLogEntry('password reset request throttled');
			}

			# same generic response as for an invalid link, so throttling is not an oracle
			$this->c->get('flash')->addMessage('error', Translations::translate('You tried to open the password reset page but the link was invalid.'));

			return $response->withHeader('Location', $this->routeParser->urlFor('auth.login'))->withStatus(302);
		}

		if(!isset($params['username']) OR !is_string($params['username']) OR !isset($params['recovertoken']) OR !is_string($params['recovertoken']))
		{
			if($securitylog)
			{
				\Typemill\Static\Helpers::addLogEntry('create reset password username or token missing');
			}

			$this->c->get('flash')->addMessage('error', Translations::translate('You tried to set a new password but username or token was invalid.'));

			return $response->withHeader('Location', $this->routeParser->urlFor('auth.login'))->withStatus(302);
		}

		$validation		= new Validation();
		
		if($validation->recoverPassword($params) !== true)
		{
			if($securitylog)
			{
				\Typemill\Static\Helpers::addLogEntry('create reset password wrong input');
			}

			$this->c->get('flash')->addMessage('error', Translations::translate('Please correct your input.'));

			return $response->withHeader('Location', $this->routeParser->urlFor('auth.resetform', [], ['username' => $params['username'], 'recovertoken' => $params['recovertoken']]))->withStatus(302);
		}

		$user 			= new User();
		$requiredUser 	= $user->setUserWithPassword($params['username']);
		if(!$requiredUser)
		{
			if($securitylog)
			{
				\Typemill\Static\Helpers::addLogEntry('create reset password user not found');
			}

			$this->c->get('flash')->addMessage('error', Translations::translate('You tried to open the password reset page but the link was invalid.'));

			return $response->withHeader('Location', $this->routeParser->urlFor('auth.login'))->withStatus(302);
		}

		$requiredUser = $user->getUserData();

		if(
			!isset($requiredUser['recovertoken'])
			OR !is_string($requiredUser['recovertoken'])
			OR !is_string($params['recovertoken'])
			OR !hash_equals($requiredUser['recovertoken'], hash('sha256', $params['recovertoken']))
		)
		{
			if($securitylog)
			{
				\Typemill\Static\Helpers::addLogEntry('create reset password wrong token');
			}

			$this->c->get('flash')->addMessage('error', Translations::translate('You tried to open the password reset page but the link was invalid.'));

			return $response->withHeader('Location', $this->routeParser->urlFor('auth.login'))->withStatus(302);
		}

		$recoverdate 	= isset($requiredUser['recoverdate']) ? $requiredUser['recoverdate'] : false;

		if(!$recoverdate)
		{
			$user->unsetValue('recovertoken');
			$user->updateUser();

			if($securitylog)
			{
				\Typemill\Static\Helpers::addLogEntry('create reset password date outdated');
			}

			$this->c->get('flash')->addMessage('error', Translations::translate('The link to recover the password was too old. Please create a new one.'));

			return $response->withHeader('Location', $this->routeParser->urlFor('auth.login'))->withStatus(302);
		}

		$now 			= new \DateTime('NOW');
		$recoverdate 	= new \DateTime($recoverdate);

		if(!$recoverdate)
		{
			$user->unsetValue('recovertoken');
			$user->unsetValue('recoverdate');
			$user->updateUser();

			if($securitylog)
			{
				\Typemill\Static\Helpers::addLogEntry('create reset password wrong date format');
			}

			$this->c->get('flash')->addMessage('error', Translations::translate('The link to recover the password was too old. Please create a new one.'));

			return $response->withHeader('Location', $this->routeParser->urlFor('auth.login'))->withStatus(302);
		}

# here we should make the interval editable
		$validDate 		= $recoverdate->add(new \DateInterval('PT1H'));

		if($validDate <= $now)
		{
			$user->unsetValue('recovertoken');
			$user->unsetValue('recoverdate');
			$user->updateUser();

			if($securitylog)
			{
				\Typemill\Static\Helpers::addLogEntry('create reset password outdated');
			}

			$this->c->get('flash')->addMessage('error', Translations::translate('The link to recover the password was too old. Please create a new one.'));

			return $response->withHeader('Location', $this->routeParser->urlFor('auth.login'))->withStatus(302);
		}

		$user->unsetValue('recovertoken');
		$user->unsetValue('recoverdate');
		$password = $user->generatePassword($params['password']);
		$user->setValue('password', $password);
		$user->updateUser();

		unset($_SESSION['old']);

		$this->c->get('flash')->addMessage('info', Translations::translate('Please login with your new password.'));
		return $response->withHeader('Location', $this->routeParser->urlFor('auth.login'))->withStatus(302);
	}
}